# 긴 되돌리기 (휴지통에서 되살리기) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 보관함 화면에서 Google Drive 휴지통에 있는 것을 원래 이름으로 폴더별로 보고, 고른 파일·폴더를 Google 안의 복사로 원래 자리에 되살린다.

**Architecture:** 주 프로세스가 rclone rc 로 (1) 폴더를 Drive ID 로 열어 휴지통 보기와 살아 있는 폴더 목록을 읽고 (2) 파일은 `backend/command copyid`, 폴더는 `sync/copy` 로 감싼 Drive 리모트의 보관함 폴더 아래에 암호화된 경로 그대로 복사한다. 명령과 `fs` 문자열은 `commands.ts` 에서만 만든다. 앱에서 지운 것은 `deleted.json` 에 ID 와 함께 적어 '최근에 앱에서 지운 것' 목록으로 보인다. 화면은 보관함 둘러보기 상자를 대신하는 `TrashBrowser`.

**Tech Stack:** Electron 45 · electron-vite · React · TypeScript · vitest · rclone 1.76 (`rclone rcd`, rc API).

**Spec:** `docs/superpowers/specs/2026-12-02-trash-restore-design.md` (문장·동작의 기준. 2절에 실제 Drive 로 잰 rc 호출의 정확한 모양이 있다.)

## Global Constraints

1. 쓰기 명령과 `fs` 문자열은 `src/main/rclone/commands.ts` 에서만 만든다. 이 계획이 더하는 것은 `trashViewFs`·`buildEncode`·`buildTrashRestoreFile`·`buildTrashRestoreDir` 넷뿐이다. 휴지통에서 지우거나 비우는 명령, `backend untrash` 는 만들지 않는다.
2. 고치지 않는다: `src/main/migration/*`, `src/main/megacmd.ts`, `src/main/verify/*`. MEGA 리모트는 어떤 새 호출에도 나오지 않는다.
3. 되살리기는 지금 있는 파일을 덮어쓰지 않는다: 파일은 `copyid` 를 보내기 **바로 앞**에 받는 쪽을 `operations/stat` 으로 확인하고 (있으면 보내지 않는다), 폴더 복사는 `IgnoreExisting`.
4. 화면에 보이는 글은 한국어이고 설계서의 문장을 글자 그대로 쓴다. 코드 주석은 영어.
5. `app.log` 에는 보관함 경로만 남긴다. Drive ID 와 암호화된 경로는 남기지 않는다.
6. 테스트: vitest, 임시 파일은 `os.tmpdir()` 아래, 출력은 깨끗하게. **구현하는 사람은 실제 Google Drive 를 건드리지 않는다** (실제 `%APPDATA%\rclone\rclone.conf` 를 읽지도 않는다). 실제 rclone 이 필요한 테스트는 `tests/transfer-fixture.ts` 의 `openVault(prefix)` (로컬 폴더 대역) 를 쓴다. 앱을 띄우지 않는다 (`electron`, `electron-vite dev/preview`).
7. git 명령을 쓰지 않는다 (프로젝트 저장소에는 커밋이 없다. 진행자가 별도 기록에 남긴다).
8. rclone 을 별도 프로세스로 띄울 때는 `--config` 를 명시한다.
9. 드물게 실패하는 테스트: `tests/e2e.test.ts > requires the per-launch credentials` 가 `fetch failed … bad port` 로 실패하면 그 파일만 다시 돌리고 보고서에 적는다.

## Review Focus

1. **연결 문자열에 끼어드는 글자** — ID·리모트 이름·폴더에 `,` `"` `:` `/` `..` 가 들어오면 만드는 함수가 거절한다 (Task 1 의 거절 테스트).
2. **받는 쪽에 이미 있는 파일** — 목록을 본 뒤 누르기 전에 생긴 것까지: `copyid` 를 부르지 않고 `exists` 를 돌려준다 (Task 3 `never copies over a file that is there`, `checks the destination again right before the copy`).
3. **끊긴 폴더 되살리기** — 기록이 남고, 받는 폴더가 이미 있어도 이어서 하며, 빠진 파일이 있으면 '일부만' (Task 3 `keeps the marker …`, `resumes …`, `says partly …`).
4. **설정의 모양** — crypt 가 아님 / `remote` 꼴이 다름 / Drive 가 아님 / `use_trash` 거짓 / 설정을 못 읽음 (Task 2 `says why the trash view can not be used`).
5. **`deleted.json`** — 깨진 파일, `id` 없는 항목, 30일 지난 것, 200개 초과 (Task 2 의 `deleted-log` 테스트).
6. **휴지통에서 사라진 항목** — `couldn't find id` / `404` / `notFound` → `휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).` (Task 3 `says so when the trash no longer has it`).

---

### Task 1: 휴지통 보기와 되살리기 명령 (`commands.ts`)

**Files:**
- Modify: `src/main/rclone/commands.ts` (맨 위 불변식 주석에 한 줄, 파일 끝에 새 함수)
- Test: `tests/commands.test.ts` (추가), `tests/trash-commands.test.ts` (새 파일, 실제 rclone)

**Interfaces:**
- Consumes: `RcCommand`, `ProtectedRemoteError`, `assertWritable`, `remoteOf` (같은 파일), `isVaultPath` (`src/main/transfer/paths.ts`).
- Produces:
```ts
/** The vault's crypt remote and what it wraps: folder `vaultFolder` of the Google Drive remote `driveRemote`. */
export type TrashSource = { vaultRemote: string; driveRemote: string; vaultFolder: string }
/** Read-only fs of ONE Drive folder, named by its id and seen through the vault's encryption: what is in the trash there (`trashed`), or what is in the vault now. */
export function trashViewFs(o: TrashSource & { dirId: string; trashed: boolean }): string
/** Asks the vault remote for the encrypted form of vault paths (read-only). The answer is `{ result: string[] }`, one per path. */
export function buildEncode(o: { vaultRemote: string; paths: string[] }): RcCommand
/** Copies ONE file out of the trash, named by its Drive id, to an encrypted path inside the vault folder, inside Google. Overwrites what is there: the caller checks first. */
export function buildTrashRestoreFile(o: TrashSource & { fileId: string; encPath: string; protectedRemotes: string[] }): RcCommand
/** Copies one trashed folder, named by its Drive id, with everything in it to an encrypted path inside the vault folder, inside Google. Files that exist are left as they are. */
export function buildTrashRestoreDir(o: TrashSource & { dirId: string; encPath: string; protectedRemotes: string[]; group?: string }): RcCommand
```

정확한 결과 (`vaultRemote 'gcrypt'`, `driveRemote 'gdrive'`, `vaultFolder 'vault'`, ID `1AbC_def-123`, 암호화 경로 `aaa/bbb`):
- `trashViewFs(trashed: true)` → `gcrypt,remote="gdrive,trashed_only,root_folder_id=1AbC_def-123:":` / `trashed: false` → `gcrypt,remote="gdrive,root_folder_id=1AbC_def-123:":`
- `buildEncode({ vaultRemote: 'gcrypt', paths: ['사진/a.txt'] })` → `{ path: 'backend/command', params: { command: 'encode', fs: 'gcrypt:', arg: ['사진/a.txt'] } }`
- `buildTrashRestoreFile` → `{ path: 'backend/command', params: { command: 'copyid', fs: 'gdrive:', arg: ['1AbC_def-123', 'gdrive:vault/aaa/bbb'], _async: true } }`
- `buildTrashRestoreDir` → `{ path: 'sync/copy', params: { srcFs: 'gdrive,trashed_only,server_side_across_configs,root_folder_id=1AbC_def-123:', dstFs: 'gdrive,server_side_across_configs:vault/aaa/bbb', createEmptySrcDirs: true, _async: true, _config: { IgnoreExisting: true, Transfers: 4, Checkers: 8, LowLevelRetries: 20 } } }` (+ `_group` 이 주어지면)

거절 (모두 `ProtectedRemoteError`; 네 함수가 함께 쓰는 확인 하나로 만든다):
- `vaultRemote`·`driveRemote`: 비었거나 `: / \ , "` 가 들어 있거나, `remoteOf(name + ':') !== name` (한 글자 이름), 또는 rclone 의 이름 규칙 `/^[\p{L}\p{N}_.+@][\p{L}\p{N}_.+@ -]*$/u` (빈칸으로 끝나지 않음) 에 맞지 않으면 거절 (검토 결정 2026-12-02). `driveRemote === vaultRemote` 도 거절. (`buildEncode` 는 `vaultRemote` 만 본다.)
- `vaultFolder`·`encPath`·`buildEncode` 의 각 경로: 빈 문자열이거나 `isVaultPath` 가 아니면 거절. `paths` 가 빈 배열이면 거절.
- `dirId`·`fileId`: `/^[A-Za-z0-9_-]{8,}$/` 가 아니면 거절.
- 쓰기 둘: `assertWritable(<받는 쪽 fs>, protectedRemotes)`.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `tests/commands.test.ts` 에 추가
```ts
const src = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }
const ID = '1AbC_def-123'

it('names one Drive folder by its id, as the trash sees it or as the vault has it', () => {
  expect(trashViewFs({ ...src, dirId: ID, trashed: true })).toBe('gcrypt,remote="gdrive,trashed_only,root_folder_id=1AbC_def-123:":')
  expect(trashViewFs({ ...src, dirId: ID, trashed: false })).toBe('gcrypt,remote="gdrive,root_folder_id=1AbC_def-123:":')
})
it('asks the vault remote for encrypted paths', () => {
  expect(buildEncode({ vaultRemote: 'gcrypt', paths: ['사진/a.txt', 'b'] })).toEqual({ path: 'backend/command', params: { command: 'encode', fs: 'gcrypt:', arg: ['사진/a.txt', 'b'] } })
})
it('restores one file by its id into the vault folder of the Drive remote', () => {
  expect(buildTrashRestoreFile({ ...src, fileId: ID, encPath: 'aaa/bbb', protectedRemotes: ['mega'] })).toEqual({
    path: 'backend/command',
    params: { command: 'copyid', fs: 'gdrive:', arg: [ID, 'gdrive:vault/aaa/bbb'], _async: true }
  })
})
it('restores one folder by its id, leaving files that exist alone', () => {
  const cmd = buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', protectedRemotes: ['mega'], group: 'g1' })
  expect(cmd).toEqual({
    path: 'sync/copy',
    params: {
      srcFs: 'gdrive,trashed_only,server_side_across_configs,root_folder_id=1AbC_def-123:',
      dstFs: 'gdrive,server_side_across_configs:vault/aaa',
      createEmptySrcDirs: true, _async: true, _group: 'g1',
      _config: { IgnoreExisting: true, Transfers: 4, Checkers: 8, LowLevelRetries: 20 }
    }
  })
  expect('_group' in buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', protectedRemotes: [] }).params).toBe(false)
})
it('refuses anything that could reach outside the vault folder or break the fs string', () => {
  const file = (o: object) => () => buildTrashRestoreFile({ ...src, fileId: ID, encPath: 'aaa', protectedRemotes: ['mega'], ...o })
  const dir = (o: object) => () => buildTrashRestoreDir({ ...src, dirId: ID, encPath: 'aaa', protectedRemotes: ['mega'], ...o })
  const view = (o: object) => () => trashViewFs({ ...src, dirId: ID, trashed: true, ...o })
  for (const bad of ['', 'a,b', 'a"b', 'a:b', 'a/b', 'short', '1AbC_def-123:', '../1AbC_def-123']) {
    expect(file({ fileId: bad })).toThrow(ProtectedRemoteError)
    expect(dir({ dirId: bad })).toThrow(ProtectedRemoteError)
    expect(view({ dirId: bad })).toThrow(ProtectedRemoteError)
  }
  for (const bad of ['', '..', 'a/../b', '/a', 'a/', 'a\\b', 'a//b']) {
    expect(file({ encPath: bad })).toThrow(ProtectedRemoteError)
    expect(dir({ encPath: bad })).toThrow(ProtectedRemoteError)
    expect(file({ vaultFolder: bad })).toThrow(ProtectedRemoteError)
    expect(dir({ vaultFolder: bad })).toThrow(ProtectedRemoteError)
  }
  for (const bad of ['', 'C', 'g,x', 'g"x', 'g:x', 'g/x', 'g\\x']) {
    expect(file({ driveRemote: bad })).toThrow(ProtectedRemoteError)
    expect(dir({ driveRemote: bad })).toThrow(ProtectedRemoteError)
    expect(view({ driveRemote: bad })).toThrow(ProtectedRemoteError)
    expect(view({ vaultRemote: bad })).toThrow(ProtectedRemoteError)
    expect(() => buildEncode({ vaultRemote: bad, paths: ['a'] })).toThrow(ProtectedRemoteError)
  }
  expect(file({ driveRemote: 'gcrypt' })).toThrow(ProtectedRemoteError)          // the two remotes must differ
  expect(file({ driveRemote: 'mega' })).toThrow(ProtectedRemoteError)            // protected
  expect(dir({ driveRemote: 'MEGA' })).toThrow(ProtectedRemoteError)
  expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: [] })).toThrow(ProtectedRemoteError)
  expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: ['a', ''] })).toThrow(ProtectedRemoteError)
  expect(() => buildEncode({ vaultRemote: 'gcrypt', paths: ['a/../b'] })).toThrow(ProtectedRemoteError)
})
```
`tests/trash-commands.test.ts` (실제 rclone, 로컬 폴더 — 우리가 믿는 옵션 이름이 실제로 '있는 파일을 그대로 둔다'는 뜻인지):
```ts
// The folder restore's own _config and createEmptySrcDirs, sent with two local folders in place of the Drive ends.
it('a folder restore copies what is missing and leaves a file that exists as it is', async () => {
  // src: a.txt 'from trash', sub/b.txt 'b', empty/   dst: a.txt 'kept as it is'
  const cmd = buildTrashRestoreDir({ vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault', dirId: '1AbC_def-123', encPath: 'x', protectedRemotes: [] })
  const { jobid } = await fx.daemon.rc<{ jobid: number }>(cmd.path, { ...cmd.params, srcFs: srcDir, dstFs: dstDir })
  expect((await waitJob(fx.daemon.rc, jobid, { pollMs: 100 })).success).toBe(true)
  expect(fs.readFileSync(path.join(dstDir, 'a.txt'), 'utf8')).toBe('kept as it is')
  expect(fs.readFileSync(path.join(dstDir, 'sub', 'b.txt'), 'utf8')).toBe('b')
  expect(fs.statSync(path.join(dstDir, 'empty')).isDirectory()).toBe(true)
})
```
- [ ] **Step 2: 실패를 확인한다** — `npx vitest run tests/commands.test.ts tests/trash-commands.test.ts` (함수가 없어 실패).
- [ ] **Step 3: 구현한다.** 맨 위 주석에 한 줄: `// Restores from the Drive trash exist only as buildTrashRestoreFile / buildTrashRestoreDir: into the vault folder of the wrapped Drive remote.`
- [ ] **Step 4: 통과를 확인한다.**
- [ ] **Step 5: 전체 확인** — `npx vitest run`, `npx tsc --noEmit -p tsconfig.json`.

---

### Task 2: 휴지통 읽기와 지운 것 기록 (`trash.ts`, `deletedLog.ts`, 자료형)

**Files:**
- Create: `src/main/vault/trash.ts`, `src/main/vault/deletedLog.ts`
- Modify: `src/shared/types.ts` (자료형, 채널, 이벤트), `src/main/vault/remove.ts` (내보내기만: 아래)
- Test: `tests/trash.test.ts`, `tests/deleted-log.test.ts`

**Interfaces:**
- Consumes: Task 1 (`TrashSource`, `trashViewFs`), `RcCaller` (`src/main/rclone/client.ts`), `isVaultPath`, `pairKey` (`src/main/transfer/scan.ts`), `overlaps` (`remove.ts`).
- Produces (`src/shared/types.ts`):
```ts
export type TrashStatus = { available: true } | { available: false; reason: string }
/** One line of the trash view. `live`: a folder that is in the vault now (it can only be entered). Every file is in the trash. */
export type TrashEntry = { id: string; name: string; isDir: boolean; size: number; modTime: string; live: boolean }
export type TrashCrumb = { id: string; name: string; live: boolean }
export type DeletedItem = { id?: string; path: string; name: string; isDir: boolean; size?: number; at: number }
export type RestoreMarker = { id: string; path: string; name: string; at: number }
export type TrashRecent = { items: DeletedItem[]; restoring: RestoreMarker | null }
/** `parentId`: the Drive id of the folder whose trash view showed this line (absent for a restore from the list of what the app deleted, or of the marker). */
export type RestoreRequest = { id: string; isDir: boolean; name: string; dir: string; parentId?: string; size?: number; rename?: boolean }
export type RestoreResult =
  | { result: 'restored'; path: string; name: string; files?: number }
  | { result: 'exists'; path: string; suggested: string }
  | { result: 'partial'; path: string; done: number; total: number }
export type TrashRunning = { id: string; name: string; isDir: boolean; done?: number; total?: number }
// Api
'trash:status': [void, TrashStatus]
'trash:open': [{ path: string }, { crumbs: TrashCrumb[]; entries: TrashEntry[] }]
'trash:list': [{ dirId: string }, TrashEntry[]]
'trash:recent': [void, TrashRecent]
'trash:restore': [RestoreRequest, RestoreResult]
'trash:dropMarker': [void, TrashRecent]
'trash:running': [void, { running: TrashRunning | null }]
// Events
'trash:recent': TrashRecent
'trash:running': { running: TrashRunning | null }
```
- Produces (`src/main/vault/remove.ts` — 동작은 바꾸지 않고 내보내기만): `export function isFalseOption(value: string | undefined): boolean` (지금의 `FALSE_VALUES` 판정), `export async function usesTrash(...)` (지금 있는 함수를 내보낸다), `export function unfinishedVaultPaths(batches: TransferBatch[]): string[]` (지금 `refusal` 안의 `touched` 계산을 함수로).
- Produces (`src/main/vault/trash.ts`):
```ts
export const TRASH_UNAVAILABLE = {
  noTrash: '이 보관함은 휴지통을 쓰지 않도록 설정되어 있어 되살릴 수 없습니다.',
  notDrive: '휴지통 보기는 Google Drive 보관함에서만 쓸 수 있습니다.',
  shape: '보관함 설정의 모양이 예상과 달라 휴지통 보기를 쓸 수 없습니다.',
  config: 'Google Drive 설정을 읽지 못해 휴지통을 볼 수 없습니다.'
} as const
export const TRASH_ERROR = {
  folderGone: '그 폴더는 지금 보관함에 없습니다. 보관함 맨 위에서 찾아 주세요.',
  noRoot: '보관함 폴더를 Google Drive 에서 찾지 못했습니다.'
} as const
export const RESTORE_REFUSAL = {
  badPath: '보관함 안의 경로가 올바르지 않습니다.',
  busy: '이전이나 검증이 도는 동안에는 되살릴 수 없습니다.',
  transfer: '전송 중인 항목과 겹칩니다. 전송이 끝난 뒤에 되살려 주세요.',
  pendingDelete: '삭제 예정이거나 지우는 중인 항목과 겹칩니다. 끝난 뒤에 되살려 주세요.',
  running: '다른 것을 되살리는 중입니다. 끝난 뒤에 다시 눌러 주세요.'
} as const
/** Reads the config. Throws an Error whose message is one of TRASH_UNAVAILABLE. */
export async function trashSource(rc: RcCaller, vaultRemote: string): Promise<TrashSource>
/** Never rejects. */
export async function trashStatus(rc: RcCaller, vaultRemote: string): Promise<TrashStatus>
export async function vaultRootId(rc: RcCaller, src: TrashSource): Promise<string>
/** The Drive id of a path that is in the vault now, or null when there is none. `path` is never ''. */
export async function liveItem(rc: RcCaller, vaultRemote: string, path: string): Promise<{ id: string; isDir: boolean; size: number } | null>
/** Pure: the lines of the trash view from rclone's listing and the ids of the folders that are live. */
export function trashEntries(listed: { ID?: unknown; Name?: unknown; IsDir?: unknown; Size?: unknown; ModTime?: unknown }[], liveDirIds: ReadonlySet<string>): TrashEntry[]
export async function listTrash(rc: RcCaller, src: TrashSource, dirId: string): Promise<TrashEntry[]>
export async function openTrash(rc: RcCaller, src: TrashSource, path: string): Promise<{ crumbs: TrashCrumb[]; entries: TrashEntry[] }>
/** `이름 (되살림).확장자`, then `(되살림 2)`, `(되살림 3)` …: the first that is not in `taken` (compared with pairKey). */
export function restoreName(name: string, taken: Iterable<string>): string
export type RestoreContext = { migrationBusy: boolean; verifyRunning: boolean; batches: TransferBatch[]; pendingDeletes: PendingDelete[]; restoring: boolean }
/** Why nothing may be restored to `path` now, or null. Checked in the order of RESTORE_REFUSAL. */
export function restoreRefusal(path: string, ctx: RestoreContext): string | null
```
- Produces (`src/main/vault/deletedLog.ts`):
```ts
export const DELETED_KEEP_MS = 30 * 24 * 60 * 60 * 1000
export const DELETED_MAX = 200
/** What the app deleted from the vault lately (so that it can be restored without searching), and the folder restore that was cut short. Emits 'update'. */
export class DeletedLog extends EventEmitter {
  constructor(file: string, now?: () => number)
  /** Items of the last 30 days, newest first. */
  recent(): TrashRecent
  add(item: Omit<DeletedItem, 'at'>): void
  /** Takes out every item with this Drive id. */
  remove(id: string): void
  setRestoring(m: RestoreMarker | null): void
}
```

규칙:
- `trashSource`: `rc('config/dump')` 가 실패 → `config`. `dump[vaultRemote]` 가 없거나 `type !== 'crypt'` → `shape`. 그 `remote` 를 `이름:폴더` 로 나눈다 (`/^([^:/\\,"]+):(.*)$/`, 폴더의 앞뒤 `/` 는 뗀다): 꼴이 아니거나, 이름이 한 글자이거나, 폴더가 비었거나 `isVaultPath` 가 아니면 → `shape`. `dump[이름]` 이 없으면 → `shape`, `type !== 'drive'` 면 → `notDrive`, `isFalseOption(use_trash)` 면 → `noTrash`. 이 순서로.
- `vaultRootId`: `operations/stat { fs: '<driveRemote>:', remote: vaultFolder }` 의 `item.ID` (문자열이고 `IsDir`). 아니면 `TRASH_ERROR.noRoot`.
- `liveItem`: `operations/stat { fs: '<vaultRemote>:', remote: path }` → `item` 이 `null` 이거나 `ID` 가 문자열이 아니면 `null`. `size` 는 `Size` 가 0 이상의 수가 아니면 0.
- `listTrash`: 두 목록을 함께 읽는다 — `operations/list { fs: trashViewFs({ …src, dirId, trashed: true }), remote: '', opt: { noMimeType: true } }` 와 `operations/list { fs: trashViewFs({ …src, dirId, trashed: false }), remote: '', opt: { dirsOnly: true, noMimeType: true, noModTime: true } }`. 하나라도 실패하면 전체가 실패한다. → `trashEntries(휴지통 목록, 살아 있는 폴더의 ID 집합)`.
- `trashEntries`: `ID`·`Name` 이 문자열이 아닌 항목은 버린다. 폴더의 `live` 는 ID 가 집합에 있는지, 파일의 `live` 는 항상 `false`. 순서: 살아 있는 폴더 → 휴지통의 폴더 → 파일; 각각 이름순 (`Intl.Collator('ko', { numeric: true, sensitivity: 'base' })`), 같은 이름은 `modTime` 이 늦은 것부터. 같은 이름을 합치지 않는다.
- `openTrash`: `path` 가 `isVaultPath` 가 아니면 `RESTORE_REFUSAL.badPath`. 마디 `[{ id: vaultRootId, name: '보관함', live: true }]` 에, 경로의 앞부분마다 (`a`, `a/b`, …) `liveItem` 으로 얻은 `{ id, name: 그 마디 이름, live: true }` 를 잇는다. 없거나 폴더가 아니면 `TRASH_ERROR.folderGone`. `entries` 는 마지막 마디의 `listTrash`.
- `restoreName`: 확장자는 마지막 `.` 뒤 (`.` 이 없거나 이름의 첫 글자이면 확장자 없음). `메모.txt` → `메모 (되살림).txt` → `메모 (되살림 2).txt`; `README` → `README (되살림)`; `.env` → `.env (되살림)`; `a.tar.gz` → `a.tar (되살림).gz`.
- `restoreRefusal`: `path === ''` 이거나 `isVaultPath` 가 아님 → `badPath` / `migrationBusy || verifyRunning` → `busy` / `unfinishedVaultPaths(batches)` 중 `overlaps(path, p)` → `transfer` / `pendingDeletes` 중 `overlaps(path, d.path)` → `pendingDelete` / `restoring` → `running`.
- `DeletedLog`: 파일 `{ version: 1, items: DeletedItem[], restoring: RestoreMarker | null }`. 읽기는 너그럽게 (없음·JSON 아님·모양이 다름 → 빈 기록; 모양이 틀린 항목만 버린다). `add` 는 `at = now()` 를 붙여 앞에 넣고, 30일 지난 것과 200개를 넘는 오래된 것을 버리고, 저장하고, `'update'` 를 낸다. `recent()` 도 30일 지난 것을 빼고 돌려준다. 저장은 임시 파일에 쓰고 이름을 바꾼다 (`src/main/vault/xdrive.ts` 가 `xdrive.json` 을 쓰는 방식). 저장 실패는 삼킨다 (기록은 메모리에 남는다 — 삭제나 되살리기를 실패로 만들지 않는다). `id` 가 없는 항목도 적는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`tests/trash.test.ts` (가짜 rc: 부른 것을 적어 두고 경로별로 답한다 — `tests/vault-remove.test.ts` 의 가짜 rclone 과 같은 방식):
```ts
const dump = (o: Record<string, Record<string, string>> = {}) => ({ gcrypt: { type: 'crypt', remote: 'gdrive:vault' }, gdrive: { type: 'drive' }, mega: { type: 'mega' }, ...o })

it('finds what the vault wraps', async () => {
  expect(await trashSource(rcWith({ 'config/dump': dump() }), 'gcrypt')).toEqual({ vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' })
  expect((await trashSource(rcWith({ 'config/dump': dump({ gcrypt: { type: 'crypt', remote: 'gdrive:/a/b/' } }) }), 'gcrypt')).vaultFolder).toBe('a/b')
})
it('says why the trash view can not be used', async () => {
  const why = async (d: unknown) => (await trashStatus(rcWith({ 'config/dump': d }), 'gcrypt'))
  expect(await why(dump())).toEqual({ available: true })
  expect(await why(new Error('down'))).toEqual({ available: false, reason: TRASH_UNAVAILABLE.config })
  for (const g of [undefined, { type: 'alias', remote: 'gdrive:vault' }, { type: 'crypt' }, { type: 'crypt', remote: 'gdrive:' }, { type: 'crypt', remote: 'C:vault' }, { type: 'crypt', remote: 'gdrive:a/../b' }, { type: 'crypt', remote: 'nosuch:vault' }]) {
    expect(await why({ ...dump(), gcrypt: g })).toEqual({ available: false, reason: TRASH_UNAVAILABLE.shape })
  }
  expect(await why(dump({ gdrive: { type: 'alias' } }))).toEqual({ available: false, reason: TRASH_UNAVAILABLE.notDrive })
  for (const v of ['false', 'FALSE', '0', 'f']) expect(await why(dump({ gdrive: { type: 'drive', use_trash: v } }))).toEqual({ available: false, reason: TRASH_UNAVAILABLE.noTrash })
  expect(await why(dump({ gdrive: { type: 'drive', use_trash: 'true' } }))).toEqual({ available: true })
})
it('builds the lines: live folders, trashed folders, then files, never merging equal names', () => {
  const listed = [
    { ID: 'f1', Name: 'dup.txt', IsDir: false, Size: 3, ModTime: '2026-12-02T07:13:59Z' },
    { ID: 'f2', Name: 'dup.txt', IsDir: false, Size: 20, ModTime: '2026-12-02T07:14:07Z' },
    { ID: 'd1', Name: '폴더', IsDir: true, Size: 0, ModTime: '2026-12-02T07:16:42Z' },
    { ID: 'd2', Name: '폴더', IsDir: true, Size: 0, ModTime: '2026-12-02T07:09:13Z' },
    { ID: 'd3', Name: '가', IsDir: true, Size: 0, ModTime: '' },
    { Name: 'no id', IsDir: false }, { ID: 'x' }
  ]
  expect(trashEntries(listed, new Set(['d1'])).map((e) => [e.id, e.name, e.isDir, e.live])).toEqual([
    ['d1', '폴더', true, true], ['d3', '가', true, false], ['d2', '폴더', true, false], ['f2', 'dup.txt', false, false], ['f1', 'dup.txt', false, false]
  ])
})
it('reads the trash of one folder and the folders that are live in it, by id', async () => {
  const src = { vaultRemote: 'gcrypt', driveRemote: 'gdrive', vaultFolder: 'vault' }
  // the fake answers operations/list by the fs it is given; assert both fs strings and both opts exactly
  …
  expect(calls).toEqual([
    ['operations/list', { fs: 'gcrypt,remote="gdrive,trashed_only,root_folder_id=1AbC_def-123:":', remote: '', opt: { noMimeType: true } }],
    ['operations/list', { fs: 'gcrypt,remote="gdrive,root_folder_id=1AbC_def-123:":', remote: '', opt: { dirsOnly: true, noMimeType: true, noModTime: true } }]
  ])   // in either order
  await expect(listTrash(rcFailingOn('root_folder_id=1AbC_def-123:":', /* the live one */), src, '1AbC_def-123')).rejects.toThrow()
})
it('opens the trash view of a folder that is in the vault, with the id of every folder on the way', async () => {
  // stat gdrive:/vault -> ROOT, stat gcrypt:/사진 -> P1, stat gcrypt:/사진/여행 -> P2
  expect((await openTrash(rc, src, '사진/여행')).crumbs).toEqual([{ id: 'ROOTROOT', name: '보관함', live: true }, { id: 'P1P1P1P1', name: '사진', live: true }, { id: 'P2P2P2P2', name: '여행', live: true }])
  await expect(openTrash(rcWhereStatIsNull, src, '없는 폴더')).rejects.toThrow(TRASH_ERROR.folderGone)
  await expect(openTrash(rc, src, 'a/../b')).rejects.toThrow(RESTORE_REFUSAL.badPath)
  await expect(openTrash(rcWithoutRoot, src, '')).rejects.toThrow(TRASH_ERROR.noRoot)
})
it('finds a free name for a file that is restored beside one of the same name', () => {
  expect(restoreName('메모.txt', ['메모.txt'])).toBe('메모 (되살림).txt')
  expect(restoreName('메모.txt', ['메모.txt', '메모 (되살림).TXT', '메모 (되살림 2).txt'])).toBe('메모 (되살림 3).txt')
  expect([restoreName('README', []), restoreName('.env', []), restoreName('a.tar.gz', [])]).toEqual(['README (되살림)', '.env (되살림)', 'a.tar (되살림).gz'])
})
it('says why nothing may be restored to a path now', () => {
  const ctx = { migrationBusy: false, verifyRunning: false, batches: [], pendingDeletes: [], restoring: false }
  expect(restoreRefusal('사진/a.txt', ctx)).toBeNull()
  expect([restoreRefusal('', ctx), restoreRefusal('a/../b', ctx)]).toEqual([RESTORE_REFUSAL.badPath, RESTORE_REFUSAL.badPath])
  expect(restoreRefusal('사진/a.txt', { ...ctx, verifyRunning: true })).toBe(RESTORE_REFUSAL.busy)
  expect(restoreRefusal('사진/a.txt', { ...ctx, batches: [uploadBatch({ status: 'running', target: '', sources: ['C:\\pc\\사진'] })] })).toBe(RESTORE_REFUSAL.transfer)
  expect(restoreRefusal('사진/a.txt', { ...ctx, batches: [uploadBatch({ status: 'done', target: '', sources: ['C:\\pc\\사진'] })] })).toBeNull()
  expect(restoreRefusal('사진/a.txt', { ...ctx, pendingDeletes: [{ id: '1', path: '사진', name: '사진', isDir: true, commitAt: 1 }] })).toBe(RESTORE_REFUSAL.pendingDelete)
  expect(restoreRefusal('사진/a.txt', { ...ctx, restoring: true })).toBe(RESTORE_REFUSAL.running)
})
```
`tests/deleted-log.test.ts`:
```ts
it('keeps what the app deleted, newest first, and tells its listeners', () => { /* add two with a moving clock -> recent().items order, 'update' emitted twice, file on disk parses */ })
it('drops what is older than thirty days and what is beyond two hundred', () => { /* clock: items at 0, +31 days -> first gone; 205 adds -> 200 kept, the oldest five gone */ })
it('starts empty from a missing, damaged or foreign file, and keeps the good items of a half-good one', () => { /* '', 'not json', '{"items":3}', and items: [good, {path: 5}, good] */ })
it('remembers an item without an id, and takes out by id only the items that have it', () => {})
it('remembers the folder restore that was cut short across a restart', () => { /* setRestoring(m); new DeletedLog(sameFile).recent().restoring toEqual m; setRestoring(null) */ })
it('goes on when the file can not be written', () => { /* file path inside a folder that does not exist and can not be made -> add() does not throw, recent() has the item */ })
```
- [ ] **Step 2: 실패를 확인한다.**
- [ ] **Step 3: 구현한다.** `remove.ts` 는 내보내기와 작은 함수 뽑기만 (기존 테스트가 그대로 통과해야 한다).
- [ ] **Step 4: 통과를 확인한다** — `npx vitest run tests/trash.test.ts tests/deleted-log.test.ts tests/vault-remove.test.ts`.
- [ ] **Step 5: 전체 확인** — `npx vitest run`, `npx tsc --noEmit -p tsconfig.json`.

---

### Task 3: 되살리기 (`restore.ts`)

**Files:**
- Create: `src/main/vault/restore.ts`
- Test: `tests/trash-restore.test.ts`

**Interfaces:**
- Consumes: Task 1 (`buildEncode`, `buildTrashRestoreFile`, `buildTrashRestoreDir`, `trashViewFs`, `TrashSource`, `ProtectedRemoteError`), Task 2 (`liveItem`, `listTrash`, `restoreName`, `RESTORE_REFUSAL`, `DeletedLog`, 자료형), `waitJob`·`RcCaller` (`src/main/rclone/client.ts`), `isVaultPath`.
- Produces:
```ts
export const RESTORE_ERROR = {
  gone: '휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).',
  noSpace: 'Google Drive 저장 공간이 부족합니다.',
  dailyLimit: 'Google 의 하루 올리기·복사 한도에 걸렸습니다. 내일 다시 해 주세요.',
  notVerified: '되살린 것을 보관함에서 확인하지 못했습니다.',
  noReason: '되살리기가 실패했습니다 (rclone 이 사유를 알려 주지 않았습니다).',
  stopped: '되살리기를 멈췄습니다. 다시 누르면 이어서 합니다.',
  badRequest: '되살릴 항목이 올바르지 않습니다.'
} as const
/** rclone's reason, made fit for the screen and the log: a known cause gets its sentence; in anything else every run of 20 or more letters, digits, '_' or '-' (a Drive id, an encrypted name) becomes '…'. */
export function restoreReason(raw: string | undefined): string
/** An error whose message is one of this feature's own sentences (it may hold a file name, never an id or an encrypted path). */
export class TrashError extends Error {}
/**
 * What a trash channel may throw to the screen and the log: a TrashError as it is; an error whose message is one of the
 * fixed sentences of TRASH_UNAVAILABLE / TRASH_ERROR / RESTORE_REFUSAL as it is; a ProtectedRemoteError (its message
 * holds the refused value) as RESTORE_ERROR.badRequest; anything else (rclone's own text) through restoreReason.
 */
export function screenError(e: unknown): Error
export const dirExistsText = (name: string): string => `‘${name}’ 폴더가 이미 보관함에 있습니다. 폴더 안으로 들어가 필요한 파일을 되살려 주세요.`
export type RestorerDeps = {
  rc: () => RcCaller
  source: () => Promise<TrashSource>
  protectedRemotes: () => Promise<string[]>
  /** Why nothing may be restored to this vault path now, or null (that another restore runs is the restorer's own rule). */
  refusal: (path: string) => string | null
  log: DeletedLog
  /** Tells the drive that this vault folder changed. */
  forget: (dir: string) => Promise<void>
  appLog: (line: string) => void
  now?: () => number
  pollMs?: number
}
/** Restores one thing at a time out of the Drive trash. Emits 'update' with `{ running: TrashRunning | null }`. */
export class TrashRestorer extends EventEmitter {
  constructor(deps: RestorerDeps)
  running(): TrashRunning | null
  /** The vault path that is being restored to, or null. */
  runningPath(): string | null
  restore(req: RestoreRequest): Promise<RestoreResult>
  /** Stops the job that runs (the app is quitting). The marker of a folder restore stays. */
  stop(): Promise<void>
}
```

`restore(req)` 의 순서 (설계서 4.3):
1. 요청 확인: `id` 가 `/^[A-Za-z0-9_-]{8,}$/`, `name` 이 비어 있지 않고 `/`·`\` 가 없으며 `.`·`..` 가 아님, `dir` 이 `isVaultPath` — 아니면 `RESTORE_ERROR.badRequest`. 받는 경로 `dest = dir === '' ? name : dir + '/' + name`.
2. 이미 도는 중이면 `RESTORE_REFUSAL.running` 으로 던진다. `deps.refusal(dest)` 가 글을 주면 그 글로 던진다.
3. 도는 것으로 표시 (`'update'`), 끝나면 (성공·실패·던짐 모두) 해제 (`'update'` — `running: null`).
3b. **출처 확인** (설계서 4.3 — 어떤 쓰기 호출보다 먼저): ID 는 다음 둘 중 하나일 때만 받는다. 아니면 `RESTORE_ERROR.badRequest`.
   - `deps.log.recent()` 의 `items` 에 같은 `id` 가 같은 `isDir` 로 있거나, `restoring` 의 `id` 가 같고 `isDir` 가 참이다 (이때는 rclone 을 부르지 않는다).
   - `req.parentId` 가 있고, `listTrash(rc, src, req.parentId)` 의 결과에 같은 `id`·같은 `isDir` 인 줄이 있으며, 폴더라면 그 줄의 `live` 가 거짓이다. (`parentId` 의 꼴이 틀려 만드는 함수가 거절해도 `badRequest`.)
3c. `restore()` 가 던지는 것은 언제나 `screenError` 를 거친 것이다: 이 파일의 문장들(`RESTORE_ERROR.*`, `dirExistsText`)은 `TrashError` 로 던지고, 명령을 만드는 함수의 `ProtectedRemoteError` 는 `RESTORE_ERROR.badRequest` 가 되며 (그 글에는 거절된 값이 들어 있다), rclone 이 준 글은 `restoreReason` 을 거친다. `deps.source()` 는 되살릴 때마다 새로 부른다 (설정을 기억해 두지 않는다).
4. **파일** (`isDir` 가 아님):
   a. `liveItem(dest)` 가 있으면 — `rename` 이 아니면 `{ result: 'exists', path: dest, suggested }` 를 돌려준다 (`suggested = restoreName(name, 그 폴더의 지금 이름들)`; 이름들은 `operations/list { fs: '<vaultRemote>:', remote: dir, opt: { noMimeType: true, noModTime: true } }`). `rename` 이면 `name ← suggested`, `dest` 를 다시 만들고 `deps.refusal(dest)` 를 다시 본다.
   b. `protectedRemotes` 를 읽고, 암호화된 경로를 얻고 (`buildEncode` → `result[0]`, 문자열이 아니거나 비면 `RESTORE_ERROR.noReason`), `buildTrashRestoreFile` 로 명령을 만든다.
   c. **`copyid` 를 보내기 직전의 마지막 호출로** `liveItem(dest)` 를 한 번 더 본다. 있으면 a 처럼 `exists` 를 돌려주고 보내지 않는다.
   d. 명령을 보내고 `waitJob`. 실패하면 사유로 던진다 (아래 '사유').
   e. 확인: `liveItem(dest)` 가 있고 폴더가 아니며, `req.size` 가 주어졌으면 `size === req.size`. 아니면 `RESTORE_ERROR.notVerified`.
   f. `deps.forget(dir)`, `deps.log.remove(id)`, `deps.appLog('보관함 되살림: ' + dest + ' (파일)')`, `{ result: 'restored', path: dest, name }`.
5. **폴더**:
   a. `resume = deps.log.recent().restoring?.id === id`. `liveItem(dest)` 가 있고 `resume` 이 아니면 `dirExistsText(name)` 으로 던진다.
   b. 되살릴 파일들: `operations/list { fs: trashViewFs({ …src, dirId: id, trashed: true }), remote: '', opt: { recurse: true, filesOnly: true, noMimeType: true, noModTime: true } }` 의 `Path` 들 (같은 것은 하나로). `total`.
   c. `deps.log.setRestoring({ id, path: dest, name, at: now() })`.
   d. 암호화된 경로, `buildTrashRestoreDir` (`group` 은 실행마다 새 이름), 보내고 `waitJob`. 도는 동안 `core/stats { group }` 의 `transfers` 로 `done` 을 갱신해 `'update'` 를 낸다 (읽지 못하면 그대로 둔다). 실패하면 사유로 던진다 — **기록은 남는다**.
   e. 확인: `operations/list { fs: '<vaultRemote>:', remote: dest, opt: { recurse: true, filesOnly: true, noMimeType: true, noModTime: true } }` 의 `Path` 들에 b 의 경로가 모두 있는지. `total === 0` 이면 `liveItem(dest)` 가 폴더인지.
   f. 모두 있으면: `setRestoring(null)`, `log.remove(id)`, `forget(dir)`, `appLog('보관함 되살림: ' + dest + ' (폴더)')`, `{ result: 'restored', path: dest, name, files: total }`. 빠진 것이 있으면: `forget(dir)`, `{ result: 'partial', path: dest, done, total }` — 기록은 남는다.
6. **사유** (`restoreReason` — rclone 이 준 글은 이 함수를 거치지 않고는 던지지 않는다. 작업의 `error` 든, rc 호출이 던진 오류든): `/couldn't find id|notFound|Error 404/i` → `gone` / `/storageQuotaExceeded/i` → `noSpace` / `/userRateLimitExceeded|rateLimitExceeded|dailyLimitExceeded|User rate limit/i` → `dailyLimit` / 비었음 → `noReason` / 그 밖에는 `raw.replace(/[A-Za-z0-9_-]{20,}/g, '…')`. 이 순서로.
7. `stop()`: 도는 작업이 있으면 `job/stop { jobid }` (실패는 삼킨다) 를 보내고 `waitJob` 이 `shouldStop` 으로 끝나게 한다. 그때 `restore()` 는 `RESTORE_ERROR.stopped` 로 던진다. 도는 것이 없으면 아무것도 하지 않는다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `tests/trash-restore.test.ts` (가짜 rc 가 부른 순서를 적는다. `DeletedLog` 는 임시 폴더의 진짜 것. 아래 테스트들은 따로 말이 없으면 그 ID 를 `log.add({ id, … })` 로 먼저 적어 둔다 — 출처 확인이 rclone 을 부르지 않게)
```ts
it('takes an id only when the app\'s own record or the trash listing vouches for it', async () => {
  // not in the log, no parentId -> badRequest, no rc call at all
  // parentId given: listTrash(parentId) holds { id: FILE, isDir: false } -> goes on (the two operations/list calls come first)
  // parentId given but the listing has no such id / has it as a folder while isDir is false / has it as a LIVE folder for a folder restore -> badRequest, and neither encode nor copyid nor sync/copy is ever called
  // parentId 'a,b' (the builder refuses) -> badRequest
})
it('never lets a Drive id or an encrypted name reach the message', () => {
  expect(restoreReason('failed copyid "1AbCdEfGhIjKlMnOpQrStUvWxYz012345" to "gdrive:vault/0pfm97f651e0gmdm8533f5oh14/cbbg8rlhf80i01m0hei56u43j0": googleapi: Error 403: forbidden')).toBe('failed copyid "…" to "gdrive:vault/…/…": googleapi: Error 403: forbidden')
  expect(restoreReason("couldn't find id: googleapi: Error 404: File not found: 1AbC., notFound")).toBe(RESTORE_ERROR.gone)
  expect(restoreReason('googleapi: Error 403: The user\'s Drive storage quota has been exceeded., storageQuotaExceeded')).toBe(RESTORE_ERROR.noSpace)
  expect(restoreReason('googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded')).toBe(RESTORE_ERROR.dailyLimit)
  expect([restoreReason(''), restoreReason(undefined)]).toEqual([RESTORE_ERROR.noReason, RESTORE_ERROR.noReason])
})
it('turns a refusal of the command builders into its own sentence', async () => { /* source() gives a driveRemote that is protected -> rejects RESTORE_ERROR.badRequest, and the message holds neither the id nor the remote name */ })
it('restores one file by its id: encode, look, copy, check, then tell everyone', async () => {
  // stat dest -> null (twice), encode -> ['ENC'], copyid -> {jobid: 7}, job/status -> success, stat dest -> { ID, Size: 4, IsDir: false }
  expect(await r.restore({ id: FILE, isDir: false, name: 'a.txt', dir: '사진', size: 4 })).toEqual({ result: 'restored', path: '사진/a.txt', name: 'a.txt' })
  expect(paths(calls)).toEqual(['operations/stat', 'backend/command' /* encode */, 'operations/stat', 'backend/command' /* copyid */, 'job/status', 'operations/stat'])
  expect(copyidArgs(calls)).toEqual([FILE, 'gdrive:vault/ENC'])
  expect([forgot, logged]).toEqual([['사진'], ['보관함 되살림: 사진/a.txt (파일)']])
  expect(updates).toEqual([{ running: { id: FILE, name: 'a.txt', isDir: false } }, { running: null }])
})
it('never copies over a file that is there: it answers with a free name instead', async () => {
  // stat dest -> exists; list 사진 -> ['a.txt', 'a (되살림).txt']
  expect(await r.restore({ id: FILE, isDir: false, name: 'a.txt', dir: '사진' })).toEqual({ result: 'exists', path: '사진/a.txt', suggested: 'a (되살림 2).txt' })
  expect(paths(calls)).not.toContain('backend/command')
})
it('checks the destination again right before the copy', async () => {
  // first stat -> null, the stat after encode -> exists  => 'exists', and the call list holds no copyid
})
it('restores under the free name when asked to', async () => {
  // rename: true -> copyid to the encoded 'a (되살림).txt', result name 'a (되살림).txt', log line with the new path
})
it('fails when the copy can not be found afterwards, or has another size', async () => { /* last stat null -> notVerified; Size 5 with req.size 4 -> notVerified; nothing logged, nothing removed from the list */ })
it('says so when the trash no longer has it', async () => {
  // job error: "couldn't find id: googleapi: Error 404: File not found: X., notFound"
  await expect(r.restore(fileReq)).rejects.toThrow(RESTORE_ERROR.gone)
})
it('passes rclone\'s reason through restoreReason, whether the job failed or the call itself threw', async () => {})
it('restores one thing at a time', async () => { /* second restore() while the first waits on its job -> rejects RESTORE_REFUSAL.running; after the first ends a new one is accepted */ })
it('asks the caller\'s rule before anything is sent, and again for the new name', async () => {})
it('refuses a request that is not a name inside the vault', async () => { /* id 'a,b', name 'a/b', name '..', dir 'a/../b' -> badRequest, no rc call */ })
it('restores a folder: marker first, copy, then every file is looked for', async () => {
  // stat dest -> null; list trash recursive -> ['b.txt', '안쪽/c.txt', '안쪽/c.txt']; encode; sync/copy -> jobid; job success; list vault recursive -> ['b.txt', '안쪽/c.txt']
  expect(await r.restore({ id: DIR, isDir: true, name: '폴더', dir: '' })).toEqual({ result: 'restored', path: '폴더', name: '폴더', files: 2 })
  expect(markerWhenCopyWasSent).toEqual({ id: DIR, path: '폴더', name: '폴더', at: 1000 })
  expect(log.recent().restoring).toBeNull()
  expect(syncCopyParams(calls)).toMatchObject({ srcFs: `gdrive,trashed_only,server_side_across_configs,root_folder_id=${DIR}:`, dstFs: 'gdrive,server_side_across_configs:vault/ENC', _config: { IgnoreExisting: true } })
})
it('says partly when files are missing afterwards, and keeps the marker', async () => {
  // vault list after the copy -> ['b.txt'] => { result: 'partial', path: '폴더', done: 1, total: 2 }; restoring still set
})
it('keeps the marker when the copy fails', async () => {})
it('will not restore a folder over one that is in the vault, unless it is the restore that was cut short', async () => {
  // stat dest -> exists, no marker -> rejects dirExistsText('폴더') and nothing is sent
  // with log.setRestoring({ id: DIR, ... }) -> goes on (resume)
})
it('restores an empty folder', async () => { /* total 0, stat dest -> IsDir true => files: 0 */ })
it('shows how many files of a folder are done while it runs', async () => { /* core/stats answers transfers 1 -> an update with done: 1, total: 2 */ })
it('stops the job when the app quits, and the marker stays', async () => { /* stop() during the wait -> job/stop sent, restore() rejects RESTORE_ERROR.stopped, restoring still set, running() null */ })
```
- [ ] **Step 2: 실패를 확인한다.**
- [ ] **Step 3: 구현한다.**
- [ ] **Step 4: 통과를 확인한다** — `npx vitest run tests/trash-restore.test.ts`.
- [ ] **Step 5: 전체 확인** — `npx vitest run`, `npx tsc --noEmit -p tsconfig.json`.

---

### Task 4: 주 프로세스 잇기 (`index.ts`, `busy.ts`, `remove.ts`)

**Files:**
- Modify: `src/main/index.ts`, `src/main/busy.ts`, `src/main/vault/remove.ts`
- Test: `tests/busy.test.ts` (고침·추가), `tests/vault-remove.test.ts` (추가)

**Interfaces:**
- Consumes: Task 2 (`trashSource`, `trashStatus`, `listTrash`, `openTrash`, `liveItem`, `restoreRefusal`, `DeletedLog`, `usesTrash`, 채널·이벤트 자료형), Task 3 (`TrashRestorer`).
- Produces:
  - `busy.ts`: `Work` 에 `restoring: boolean`. `isBusy` 는 그것도 본다. `quitLines` 는 `backingUp` 줄 다음, `pendingDeletes` 줄 앞에 `되살리는 중입니다. 멈추며, 다시 되살리면 이어서 합니다.`
  - `remove.ts`: `DELETE_REFUSAL.restoring = '되살리는 중인 항목과 겹칩니다. 끝난 뒤에 지워 주세요.'` (`transfer` 다음 자리), `DeleteContext.restoring?: string | null` (되살리는 중인 보관함 경로). `refusal` 은 `transfer` 확인 다음에 `ctx.restoring != null && overlaps(path, ctx.restoring)` 이면 그 글을 돌려준다.

`index.ts` 에서 할 일 (자동 테스트가 없는 부분 — 검토자가 설계서 4.2·4.3·5 와 줄 단위로 대조한다):
1. `boot()` 에서 (X: 지켜보기를 만드는 자리 옆) `deletedLog = new DeletedLog(path.join(userData(), 'deleted.json'))` 와 `restorer = new TrashRestorer({ rc: () => daemon.rc, source: () => trashSource(daemon.rc, settings.vaultRemote), protectedRemotes: protectedNow, refusal: (p) => restoreRefusal(p, restoreContext()), log: deletedLog, forget: (dir) => vault.forget(daemon.rc, settings.vaultRemote, dir), appLog })`.
2. `restoreContext()` = `{ migrationBusy: migrationBusy(), verifyRunning: verifier.state.running, batches: transferQueue.state.batches, pendingDeletes: pendingDeletes.list(), restoring: false }`.
3. `deleteContext()` 에 `restoring: restorer.runningPath()`.
4. `commitDelete`: 삭제를 보내기 **전에** `liveItem(daemon.rc, settings.vaultRemote, d.path)` 로 ID 와 크기를 읽고 (실패하면 없는 것으로), `usesTrash(daemon.rc, settings.driveRemote)` 를 읽는다 (실패하면 거짓으로). 삭제가 성공한 뒤, 휴지통을 쓰는 설정이면 `deletedLog.add({ id, path: d.path, name: d.name, isDir: d.isDir, size })`. 이 기록의 어떤 실패도 삭제를 실패로 만들지 않는다. 지금의 `refusal` 다시 보기·로그 줄·`forget` 은 그대로.
5. 채널: `trash:status` → `trashStatus(daemon.rc, settings.vaultRemote)` / `trash:open` → `openTrash(daemon.rc, await trashSource(…), a?.path)` / `trash:list` → `listTrash(daemon.rc, await trashSource(…), a?.dirId)` / `trash:recent` → `deletedLog.recent()` / `trash:restore` → `restorer.restore(a)` / `trash:dropMarker` → `deletedLog.setRestoring(null)` 뒤 `deletedLog.recent()` / `trash:running` → `{ running: restorer.running() }`.
   - `trash:open`·`trash:list`·`trash:restore` 가 던지는 오류는 모두 `screenError(e)` (Task 3) 를 거쳐 던진다: rclone 의 글과 명령 만드는 함수의 거절 글에는 Drive ID·암호화된 경로·거절된 값이 들어 있고, `handle()` 은 실패 글을 `app.log` 에 적는다 (과제 2 검토 2026-12-02).
6. 이벤트: `deletedLog.on('update', () => send('trash:recent', deletedLog.recent()))`, `restorer.on('update', (e) => send('trash:running', e))`.
7. `work()` 에 `restoring: restorer.running() !== null`.
8. 절전 방지: 되살리기가 도는 동안 `powerSaveBlocker` 를 건다 (전송·X: 것과 같은 방식. 같은 모양의 도우미가 이미 둘 있으므로 작은 공장 함수 하나로 만들어 새 것에 쓰고, 기존 둘을 그것으로 바꾸는 것은 동작이 같을 때만 한다).
9. `shutdown()`: `pendingDeletes.cancelAll()` 다음에 `await Promise.race([restorer.stop(), sleep(2000)]).catch(() => undefined)`.
10. `QUIET_CHANNELS` 에 `trash:status`, `trash:recent`, `trash:running`.
11. `boot()` 이 `restorer`·`deletedLog` 를 만들기 전에 채널이 불리는 일이 없게 한다 (지금의 `xdrive` 와 같은 순서를 따른다).

- [ ] **Step 1: 실패하는 테스트를 쓴다**

`tests/busy.test.ts` — 기존 `Work` 값들에 `restoring: false` 를 더하고:
```ts
it('counts a restore from the trash as work under way', () => {
  expect(isBusy({ ...none, restoring: true })).toBe(true)
  expect(quitLines({ ...none, restoring: true })).toEqual(['되살리는 중입니다. 멈추며, 다시 되살리면 이어서 합니다.'])
  const all = quitLines({ transfers: 2, xdrivePending: 3, xdriveCopying: 1, migrating: true, verifying: true, backingUp: true, restoring: true, pendingDeletes: 1 })
  expect(all.slice(-3)).toEqual(['이 PC에 저장하는 중입니다. 멈추며, 같은 폴더를 다시 고르면 이어서 받습니다.', '되살리는 중입니다. 멈추며, 다시 되살리면 이어서 합니다.', '삭제 예정 1개는 취소됩니다 (지워지지 않습니다).'])
})
```
`tests/vault-remove.test.ts` 에 추가:
```ts
it('will not delete what is being restored, nor a folder above or below it', () => {
  const ctx = { migrationBusy: false, verifyRunning: false, batches: [], xdrive: { mounted: true, queued: [], leftover: 0 }, restoring: '사진/여행' }
  expect([refusal('사진/여행', ctx), refusal('사진', ctx), refusal('사진/여행/a.jpg', ctx)]).toEqual([DELETE_REFUSAL.restoring, DELETE_REFUSAL.restoring, DELETE_REFUSAL.restoring])
  expect(refusal('사진/다른것', ctx)).toBeNull()
  expect(refusal('사진/여행', { ...ctx, restoring: null })).toBeNull()
})
```
- [ ] **Step 2: 실패를 확인한다.**
- [ ] **Step 3: 구현한다.**
- [ ] **Step 4: 통과를 확인한다** — 두 테스트 파일.
- [ ] **Step 5: 전체 확인** — `npx vitest run`, `npx tsc --noEmit -p tsconfig.json`, `npx electron-vite build`. 보고서에 1~11 각각이 `index.ts` 의 어느 줄인지 적는다.

---

### Task 5: 화면 — 휴지통 보기 (`TrashBrowser.tsx`, `trashView.ts`)

**Files:**
- Create: `src/renderer/src/screens/trashView.ts`, `src/renderer/src/screens/TrashBrowser.tsx`
- Modify: `src/renderer/src/screens/VaultScreen.tsx` (`Browser` 의 머리와 `VaultScreen` 이 `Browser` 를 그리는 자리), `src/renderer/src/styles.css`
- Test: `tests/trash-view.test.ts`

**Interfaces:**
- Consumes: Task 2 의 자료형과 채널 (`trash:status`·`trash:open`·`trash:list`·`trash:recent`·`trash:restore`·`trash:dropMarker`·`trash:running`, 이벤트 `trash:recent`·`trash:running`), `Modal`·`Button`·`ErrorText`·`Loading`·`Empty`·`Badge`·`VirtualList`·`FolderIcon`·`FileIcon` (`ui.tsx`), `useAction`, `call`·`subscribe` (`api.ts`), `formatBytes`·`formatDateTime`·`formatCount`.
- Produces (`trashView.ts`, 모두 순수):
```ts
export const TRASH_BUTTON = '휴지통 보기'
export const TRASH_TITLE = '휴지통 보기'
export const TRASH_BACK = '보관함으로 돌아가기'
export const TRASH_BADGE = '휴지통'
export const RESTORE_BUTTON = '되살리기'
export const RESTORED_MARK = '되살렸습니다'
export const TRASH_LOADING = '휴지통을 읽는 중…'
export const TRASH_EMPTY = '이 폴더에는 휴지통에 있는 파일이 없습니다.'
export const TRASH_NO_DROP = '휴지통 보기에서는 올릴 수 없습니다. ‘보관함으로 돌아가기’를 누른 뒤 올려 주세요.'
export const TRASH_NOTES = [
  'Google Drive 휴지통에 있는 것입니다. 지운 지 30일이 지나면 Google 이 완전히 지웁니다. 언제 지웠는지는 Google 이 알려 주지 않아, 날짜는 파일을 마지막으로 고친 날짜입니다.',
  '되살리면 원래 자리에 사본이 생깁니다. 휴지통의 것은 30일이 될 때까지 남아 저장 공간을 차지합니다.'
] as const
export const RECENT_TITLE = '최근에 앱에서 지운 것'
export const RECENT_NOTE = '탐색기(X:)에서 지운 것은 여기 나오지 않습니다. 있던 폴더로 가서 찾아 주세요.'
export const RECENT_FIRST = 10
export function trashLoadError(reason: string): string                 // `휴지통을 읽지 못했습니다: ${reason}`
/** The vault path of the place the crumbs lead to ('' at the top). */
export function crumbPath(crumbs: TrashCrumb[]): string
/** The deepest folder on the way that is in the vault now: where the ordinary view goes back to. */
export function liveReturnPath(crumbs: TrashCrumb[]): string
export function canRestore(e: TrashEntry): boolean                      // every file; a folder only when it is not live
export function recentLine(d: DeletedItem): string                      // `${name} — ${있던 곳} — ${formatDateTime(at)}`
export function recentShown(items: DeletedItem[], all: boolean): { shown: DeletedItem[]; more: number }
export function parentOf(path: string): string
export function runningText(r: TrashRunning): string
export function resultText(r: RestoreResult, o: { name: string; isDir: boolean }): string
export function failedText(name: string, reason: string): string       // `‘${name}’을 되살리지 못했습니다: ${reason}`
export function existsDialog(name: string, suggested: string): { title: string; body: string }
export function markerText(m: RestoreMarker): string                    // `‘${name}’ 폴더를 되살리다 멈췄습니다.`
```
- Produces (`TrashBrowser.tsx`): `export default function TrashBrowser(props: { startPath: string; active: boolean; onClose: (livePath: string) => void })`.

글 (설계서 4.1~4.3 그대로):
- `recentLine`: 있던 곳은 `parentOf(path)`, 맨 위면 `보관함 맨 위`.
- `runningText`: 파일 `‘${name}’ 되살리는 중…` / 폴더 `‘${name}’ 폴더 되살리는 중… 파일 ${done ?? 0}개`, `total` 이 있으면 `‘${name}’ 폴더 되살리는 중… 파일 ${done ?? 0}개 / 총 ${total}개`.
- `resultText`: `restored` 파일 — 되살린 이름이 요청한 이름과 같으면 `‘${name}’을 되살렸습니다.`, 다르면 `‘${r.name}’ 이름으로 되살렸습니다.` / `restored` 폴더 `‘${name}’ 폴더를 되살렸습니다 (파일 ${formatCount(files)}개).` / `partial` `‘${name}’ 폴더를 일부만 되살렸습니다: 파일 ${formatCount(total)}개 중 ${formatCount(done)}개.` (`exists` 는 창으로 처리하므로 빈 문자열)
- `existsDialog`: 제목 `‘${name}’이 이미 있습니다.`, 본문 `같은 이름의 파일이 그 자리에 있습니다. 덮어쓰지 않고 ‘${suggested}’ 이름으로 되살릴 수 있습니다.`

화면:
- `VaultScreen`: 둘러보기 상자 머리의 [새로 고침] 옆에 `TRASH_BUTTON`. 처음에 `call('trash:status')` 로 읽어, 쓸 수 없으면 단추 대신 그 `reason` 을 흐린 글(`muted`)로 보인다 (읽는 중에는 아무것도 보이지 않는다). 누르면 `Browser` 대신 `TrashBrowser` 를 그린다 (`startPath` = 지금 보고 있던 폴더). 이 동안 `Browser` 는 떼어 내지 않고 숨긴다 (`hidden`, `active={false}` — 삭제 예정 줄과 올리기 알림을 잃지 않게). `onClose(livePath)` 가 오면 `Browser` 를 그 폴더로 옮기고 다시 보이며, **목록을 다시 읽는다** (같은 폴더여도). 이를 위해 `Browser` 가 지금 폴더(`path`)를 밖에서 받고 바꿀 수 있게 한다 (가장 작게: `path`·`setPath` 를 `VaultScreen` 으로 올린다).
- `TrashBrowser` (상자 하나, `className="card browser is-trash"`, `data-dropzone` 없음):
  - 머리: 제목 `TRASH_TITLE`, [새로 고침], [`TRASH_BACK`] → `onClose(liveReturnPath(crumbs))`.
  - 맨 위 줄들 (있을 때만, 이 순서): 도는 중 `runningText` / 멈춘 기록 `markerText` + [이어서 되살리기] (→ `trash:restore { id, isDir: true, name, dir: parentOf(path) }`) + [그만두기] (→ `trash:dropMarker`) — 도는 중에는 이 줄을 숨긴다 / 마지막 결과 (`resultText` 또는 `failedText`, 실패는 `ErrorText`) + 성공이면 [그 폴더 보기] (→ `onClose(parentOf(되살린 경로))`).
  - `최근에 앱에서 지운 것` 구역: `call('trash:recent')` 로 읽고 이벤트 `trash:recent` 로 받는다. `recentShown` 대로 줄 + [더 보기]. 줄: `recentLine`, [`RESTORE_BUTTON`] (`id` 가 있을 때만; → `trash:restore { id, isDir, name, dir: parentOf(path), size }`), [있던 폴더 열기] (→ `trash:open { path: parentOf(path) }`, 실패하면 그 글을 `ErrorText` 로). 항목이 없으면 구역 제목과 줄은 없고 `RECENT_NOTE` 만 보인다.
  - 위치: `휴지통` › 마디들 (첫 마디 `보관함`). 휴지통에 있는 폴더의 마디에는 `TRASH_BADGE`. 마디를 누르면 `call('trash:list', { dirId })` 로 그 폴더를 읽고 뒤의 마디를 버린다.
  - 목록: 처음에 `call('trash:open', { path: startPath })` (실패하면 — 그 폴더가 없어졌으면 — `''` 로 한 번 더). 줄: 폴더는 이름을 누르면 들어간다 (`trash:list`, 마디를 잇는다: `{ id, name, live }`), 휴지통의 폴더에는 `TRASH_BADGE` 와 [`RESTORE_BUTTON`]; 파일은 이름·크기·수정한 날짜·[`RESTORE_BUTTON`]. 이번에 되살린 ID 의 줄은 단추 대신 `RESTORED_MARK`. 줄의 열쇠는 `id`.
  - [`RESTORE_BUTTON`] → `call('trash:restore', { id, isDir, name, dir: crumbPath(crumbs), parentId: 지금 폴더(마지막 마디)의 id, size })` (목록의 줄에서는 `parentId` 를 반드시 보낸다. '최근에 앱에서 지운 것'과 [이어서 되살리기] 에서는 보내지 않는다 — 주 프로세스가 자기 기록으로 확인한다). 답이 `exists` 면 `Modal` (`existsDialog`, [다른 이름으로 되살리기] → 같은 요청에 `rename: true`, [취소] `data-autofocus`). 던져진 오류는 `failedText`.
  - 도는 중 (`trash:running` 을 `call` 로 처음 읽고 이벤트로 받는다) 에는 모든 [`RESTORE_BUTTON`]·[이어서 되살리기] 가 꺼진다.
  - 읽는 중 `TRASH_LOADING`, 실패 `trashLoadError` + [다시 시도], 비었으면 `TRASH_EMPTY`.
  - 파일을 끌어다 놓으면 올리지 않고 `TRASH_NO_DROP` 을 보인다 (다음 조작 때 지운다).
  - 상자 아래 작은 글 `TRASH_NOTES` 두 줄.
  - 늦게 온 답이 다른 폴더의 목록을 덮지 않게 한다 (요청 번호). `active` 가 거짓인 동안에는 새로 읽지 않는다.
- 스타일: `.browser.is-trash` 의 테두리를 경고색 계열로 (기존 변수 사용), 표지는 `Badge` 를 쓴다.

- [ ] **Step 1: 실패하는 테스트를 쓴다** — `tests/trash-view.test.ts`
```ts
const crumbs = [{ id: 'R', name: '보관함', live: true }, { id: 'A', name: '사진', live: true }, { id: 'B', name: '옛 여행', live: false }, { id: 'C', name: '안쪽', live: false }]
it('knows where the crumbs lead, and where the ordinary view can go back to', () => {
  expect([crumbPath(crumbs), liveReturnPath(crumbs), crumbPath(crumbs.slice(0, 1)), liveReturnPath(crumbs.slice(0, 1))]).toEqual(['사진/옛 여행/안쪽', '사진', '', ''])
})
it('offers a restore for every file and for a folder only when it is in the trash', () => {
  const e = (o: Partial<TrashEntry>): TrashEntry => ({ id: 'x', name: 'n', isDir: false, size: 1, modTime: '', live: false, ...o })
  expect([canRestore(e({})), canRestore(e({ isDir: true })), canRestore(e({ isDir: true, live: true }))]).toEqual([true, true, false])
})
it('words a line of what the app deleted lately', () => {
  const at = new Date(2026, 11, 2, 16, 5).getTime()
  expect(recentLine({ id: 'i', path: '사진/여행/a.jpg', name: 'a.jpg', isDir: false, at })).toBe(`a.jpg — 사진/여행 — ${formatDateTime(at)}`)
  expect(recentLine({ path: 'top.txt', name: 'top.txt', isDir: false, at })).toBe(`top.txt — 보관함 맨 위 — ${formatDateTime(at)}`)
})
it('shows ten of them until more are asked for', () => {
  const items = Array.from({ length: 13 }, (_, i) => ({ path: `f${i}`, name: `f${i}`, isDir: false, at: i }))
  expect([recentShown(items, false).shown.length, recentShown(items, false).more, recentShown(items, true).shown.length, recentShown(items.slice(0, 3), false).more]).toEqual([10, 3, 13, 0])
})
it('says what is being restored', () => {
  expect(runningText({ id: 'i', name: 'a.txt', isDir: false })).toBe('‘a.txt’ 되살리는 중…')
  expect(runningText({ id: 'i', name: '폴더', isDir: true })).toBe('‘폴더’ 폴더 되살리는 중… 파일 0개')
  expect(runningText({ id: 'i', name: '폴더', isDir: true, done: 3, total: 12 })).toBe('‘폴더’ 폴더 되살리는 중… 파일 3개 / 총 12개')
})
it('says how a restore ended', () => {
  expect(resultText({ result: 'restored', path: '사진/a.txt', name: 'a.txt' }, { name: 'a.txt', isDir: false })).toBe('‘a.txt’을 되살렸습니다.')
  expect(resultText({ result: 'restored', path: '사진/a (되살림).txt', name: 'a (되살림).txt' }, { name: 'a.txt', isDir: false })).toBe('‘a (되살림).txt’ 이름으로 되살렸습니다.')
  expect(resultText({ result: 'restored', path: '폴더', name: '폴더', files: 1234 }, { name: '폴더', isDir: true })).toBe(`‘폴더’ 폴더를 되살렸습니다 (파일 ${formatCount(1234)}개).`)
  expect(resultText({ result: 'partial', path: '폴더', done: 3, total: 12 }, { name: '폴더', isDir: true })).toBe('‘폴더’ 폴더를 일부만 되살렸습니다: 파일 12개 중 3개.')
  expect(failedText('a.txt', '휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).')).toBe('‘a.txt’을 되살리지 못했습니다: 휴지통에서 찾지 못했습니다 (30일이 지났거나 이미 비워졌습니다).')
})
it('asks before restoring beside a file of the same name', () => {
  expect(existsDialog('a.txt', 'a (되살림).txt')).toEqual({ title: '‘a.txt’이 이미 있습니다.', body: '같은 이름의 파일이 그 자리에 있습니다. 덮어쓰지 않고 ‘a (되살림).txt’ 이름으로 되살릴 수 있습니다.' })
})
it('holds the fixed sentences of the trash view', () => {
  expect([TRASH_BUTTON, TRASH_BACK, TRASH_EMPTY, TRASH_NO_DROP, RECENT_TITLE, RECENT_NOTE, markerText({ id: 'i', path: '폴더', name: '폴더', at: 1 }), trashLoadError('사유')]).toEqual([
    '휴지통 보기', '보관함으로 돌아가기', '이 폴더에는 휴지통에 있는 파일이 없습니다.',
    '휴지통 보기에서는 올릴 수 없습니다. ‘보관함으로 돌아가기’를 누른 뒤 올려 주세요.',
    '최근에 앱에서 지운 것', '탐색기(X:)에서 지운 것은 여기 나오지 않습니다. 있던 폴더로 가서 찾아 주세요.',
    '‘폴더’ 폴더를 되살리다 멈췄습니다.', '휴지통을 읽지 못했습니다: 사유'
  ])
  expect(TRASH_NOTES).toHaveLength(2)
})
```
- [ ] **Step 2: 실패를 확인한다.**
- [ ] **Step 3: `trashView.ts` 를 구현하고 화면을 만든다.**
- [ ] **Step 4: 통과를 확인한다.**
- [ ] **Step 5: 전체 확인** — `npx vitest run`, `npx tsc --noEmit -p tsconfig.json`, `npx electron-vite build`.

---

### Task 6: 실제 Drive 확인, 설치, 기록 (진행자가 한다)

- [ ] **Step 1:** 전체 테스트 + tsc + 빌드. 설치 파일을 C: 에 만든다 (`npx electron-builder --win nsis "-c.directories.output=C:/Users/pllop/dev/cloudvault-dist/v7"`).
- [ ] **Step 2: 시험용 실행 — 실제 Drive 의 시험 폴더** (실제 보관함 아님): 새 프로필 폴더 (작업 폴더로 들어가지 않는다 — 들어가면 나중에 지울 수 없다), `RCLONE_CONFIG` = 임시 설정 (`gdrive` 는 실제 설정의 사본, `gcrypt` 는 `gdrive:cloudvault-trash-test` 위의 시험용 crypt, `mega` 는 로컬 alias), `RCLONE_CACHE_DIR` 시험용, `settings.json` 에 `vaultFolder: "cloudvault-trash-test"`·`mountPoint: "Y:"`·`recoveryKitSaved: true`. 띄운 뒤 보관함 목록에 시험 폴더의 것만 보이는지 먼저 확인한다. 설계서 6절의 항목 전부: 휴지통 보기 열기 / 같은 이름의 폴더·파일이 줄마다 따로 / 고른 파일 되살리기 (오래된 `dup.txt`) / 이미 있을 때 다른 이름 / 휴지통의 폴더 되살리기 / 폴더가 이미 있을 때 거절 / 앱에서 지운 뒤 '최근에 앱에서 지운 것' 에서 되살리기 / 큰 파일(40MB) 이 몇 초 안에 / Y: 에서 탐색기로 지운 것이 보이는지 / 되살리는 중 겹치는 삭제 거절 / 도는 중 앱 종료 뒤 [이어서 되살리기] (파일이 여럿인 폴더로). 시험용 사본에서 '자동 연결'·구독 종료일·보관함 초기화는 건드리지 않는다.
- [ ] **Step 3: 치우기** — 시험 폴더 `cloudvault-trash-test` 를 지운다 (살아 있는 것과 휴지통의 것 모두, 휴지통을 거치지 않고), 임시 설정(토큰 사본)을 지운다.
- [ ] **Step 4: 교체 전 확인과 교체** (v6 때와 같다: 실행 중인 앱이 설치본인지, 전송·이전·검증이 돌지 않는지, 실제 임시 보관에 `Dirty` 0개, X: 복사 중 아님 → 소스 백업 → 주 프로세스 `taskkill /T /F` → 설치 파일 `/S` → `--hidden` 실행 → 확인).
- [ ] **Step 5: 기록** — HANDOFF, 진행 기록 보관, 변경 기록의 `main` 올리기.
- [ ] **Step 6: 보고** — 사용자에게: 달라진 것, 승인된 설계서에서 바뀐 점 (ID 방식), 대신 정한 것, 실제 보관함에서 한 번 해 볼 방법.
