# v13 — a week of daily use: 12 complaints (design)

Date 2026-12-08 · base `main` = `9555b50` (v12.4) · branch `v13` · approved by the user 12-08 ("실측까지 포함해 진행… 나머지는 권장대로").
Record of the investigation: `D:\코덱스 프로젝트\08_클라우드_보관함\raw\2026-12-08-v13\ledger.md` (numbers and proofs are there).

## 1. Intent

The user used v12.4 for a week and wrote down twelve things that got in the way. Two are bugs that make the app look
broken (8, 12), two are about trust in what the transfer screen says (4, 5), one is raw speed (6), the rest make the
vault screen as direct as Explorer (1, 2, 3, 7, 9, 10, 11). Success = each of the twelve is gone in daily use, and
nothing that worked in v12.4 changes.

Non-goals: MEGA migration code, the X: drive's own upload queue, the search index design, any change of how files are
stored in the vault. Anti-goals: anything that can delete or overwrite a real vault item other than the one the user
chose; a time left that is "smooth" but wrong; new npm dependencies.

## 2. Constraints (all bundles)

- Frozen: `src/main/migration/*`, `src/main/megacmd.ts`, `src/main/verify/*`, `package.json`, `package-lock.json`.
- Every text the user sees is Korean; drive letter through `driveLetter()`, particles through `shared/josa.ts`.
- No file name, path, id or token in `app.log` or in an error that is logged. Screen texts may name files.
- Saved files: only new optional keys or new files. v12.4 must still start on the same profile (rollback).
- Never test against the real vault or the real X:. Sandbox = profile Y: (`raw\2026-12-04-finish\final-check-brief.md`,
  `C:\Users\pllop\dev\cvsb12-tools`). Real Drive only inside a throwaway folder and only where this spec says so.
- No bulk reads/writes on D:. Scratch data, builds for checks and installers go to C:.
- Change history: `GIT_DIR=%APPDATA%\cloudvault\source-history.git`, `GIT_WORK_TREE=D:\CloudVault`. Implementers do not
  commit; the controller commits after its own check (typecheck, full vitest, build).
- Tests first for every pure rule (vitest, existing style: pure view/logic modules beside thin components).

## 3. Approaches considered

- **Trash (3, 12)** — (a) keep rclone only: cannot delete by id, so doubled names stay refused, and a flat list means
  walking all 12,456 folders; (b) the app's own list of what it deleted: misses deletes made through X:; (c) **Google
  Drive API by id for the bin only** — one query lists everything trashed, restore is a real un-trash, delete works
  whatever the names. Chosen: (c). The app already asks Google's token endpoint (`google-login.ts`). Cost: the first
  code path that writes to Drive without rclone, so it gets its own guard and tests (section 6).
- **Time left (4)** — (a) MEGA's way (remaining bytes ÷ 5-second mean speed, median of 9; read from MEGA's public
  source): bytes only, wrong on Drive where each new file costs ~1.7 s; (b) v12.2's `max(bytes, files × constant)`:
  right in the two pure cases, short in mixes, constants fixed; (c) **two costs learned from the batch itself**
  (seconds per file + seconds per byte), shown every second, with a simulator test that fixes the allowed error.
  Chosen: (c).
- **Duplicate check (6)** — (a) trust name + size always: instant, but silently wrong for a changed file of equal
  size; (b) keep comparing content at today's rate (7–9 files/s): the 45–71 minute checks; (c) **compare much faster,
  remember what was compared, and let the user skip the comparison when it would be long**. Chosen: (c).
- **Names X: shows differently (8)** — (a) keep refusing and explain better; (b) rename the vault items; (c) **build
  the path X: really shows** (WinFsp maps the characters to U+F000 + code; measured). Chosen: (c).
- **Favourites (9)** — (a) Drive "starred" metadata: not reachable through the crypt remote, no folders; (b) real
  folders with copies/shortcuts in the vault: changes X:; (c) **a local file on this PC** with virtual folders.
  Chosen: (c) — names already live on this PC in the search index.

## 4. Bundle A — vault screen (items 1, 2, 7, 8, 9, 11)

### A1 (item 8) the path X: shows
- `shared/vaultNames.ts`: a segment's X: name = each of `< > : " | ? *` replaced by U+F000 + its code (measured on
  rclone 1.76 + WinFsp for `| ? * : < >`; `"` and control characters U+0001–U+001F must be measured in a sandbox mount
  before they are mapped — otherwise they stay refused). Still refused: a trailing space or '.', device names, an empty
  segment, `\`. Add the reverse (`fromXName`) and use it wherever a name read from X: is turned into a vault path (the
  "being copied in" scan and anything else that lists X:).
- `xPathOf` returns the mapped path, so open, thumbnails (`thumbWants`), and the X:-side folder rename in `move.ts`
  work for these names. Verify each in a sandbox mount (crypt over a scratch folder, **never letter X:**): open, a
  thumbnail of an image inside `fold|er`, rename of `a?b` to `c` and of `c` to `d|e` through X:.
- `vault:open` checks that the mapped path exists before opening; if not: `X: 에서 이 항목을 찾지 못했습니다. 새로 고친
  뒤 다시 해 보거나 내려받기를 써 주세요.` `OPEN_TEXT.nameDiffers` stays only for the still-refused names.
- Known limit, unchanged: 32 vault paths are longer than 259 characters on X:.

### A2 (item 2) show in Explorer
- IPC `vault:reveal { path }`: needs the app's own mount; item → `shell.showItemInFolder(xPath)`; `path === ''` or a
  folder asked to be opened itself → `shell.openPath`. Refusals reuse the open texts (not connected / name).
- Where: context menu `탐색기에서 보기` (one picked item), on empty space `이 폴더를 탐색기에서 열기`; a quiet icon
  button on list rows next to the download/delete ones (tooltip `탐색기에서 보기 (X:)`); search results and
  favourites the same. Not connected → disabled, tooltip `X: 가 연결되어 있지 않습니다`.
- Transfer screen: a finished or running **upload** batch gets a folder button `올린 곳 열기` (its target folder on
  X:); a **download** batch gets `받은 폴더 열기` (its target folder).

### A3 (item 1) open the folder a download went to
- New file `downloads.json` (app data): one record per picked source of a download batch that ended with at least one
  file sent or already there: `{ path, isDir, local, at }` (`local` = the item's own path on the PC). Newest wins, at
  most 5,000 records, atomic write like `transfers.json`.
- Look-up for a vault item: its own record, else the nearest ancestor's record plus the relative path.
- IPC `downloads:for { dir }` (records for the items of one folder, incl. inherited) and `downloads:open { path }`:
  the item exists on the PC → `showItemInFolder`; only its folder exists → open that; neither → error
  `받은 폴더가 지금은 없습니다.` and the record is dropped.
- Where: context menu `받은 폴더 열기` (shown disabled when there is no record), and on list rows a second quiet
  folder button only on rows that have a record (tooltip `받은 폴더 열기 — <PC folder>`). Tray menu: `마지막으로 받은
  폴더 열기` (`settings.lastDownloadFolder`; disabled when none).

### A4 (item 11) type icons
- `shared/fileKinds.ts`: `fileKind(name)` → `image | video | audio | text | document | archive | app | unknown`
  (+ folder from `isDir`). Extension lists there, lower-cased, tested. `thumbKind` keeps deciding thumbnails.
- `icons.tsx`: one line icon per kind in the existing style, each with its own tint (CSS variables, both themes).
  Used in list rows, tiles, search results, favourites, the bin, the picker.
- A file that shows a thumbnail gets a small badge of its kind in the thumbnail's bottom-left corner (tile and list
  row; the hover preview has none).

### A5 (item 7) folder tiles show what is inside
- Large-icon view only: a folder tile shows up to four thumbnails of its first image/video files (direct children, by
  name), as a 2×2 mosaic inside a folder outline, so it still reads as a folder. No such file → the folder icon.
- Main: `vault:folderPreviews { paths }` → for each folder its first ≤4 thumbnail-able children from the name index
  (no index or not connected → none). The thumbnails come through the existing pipeline and store (in view only,
  behind the file thumbnails in priority). A folder's preview is dropped when the app knows the folder changed.
- UI pref `folderPreviews: boolean` (default true): 설정 > 화면 `폴더 안 미리보기`.

### A6 (item 9) favourites
- New file `favorites.json`: `{ version: 1, folders: [{ id, name, parentId }], items: [{ path, isDir, folderId, at }] }`.
  Favourite folders are virtual and may nest (depth ≤ 8). Pure module + tests for every change (add, remove, move,
  rename folder, delete folder = its registrations go, the real items stay).
- The app's own move/rename keeps registered paths in step (the item and everything under a moved folder); an item
  that is no longer in the vault shows dimmed with `찾을 수 없음` and can only be removed from favourites.
- Side menu: `즐겨찾기` as a child entry under `보관함`. It is the vault screen in favourites mode: same rows/tiles,
  thumbnails, icons, open, download, reveal, sort; crumbs `즐겨찾기 › <folder>`; commands `새 폴더`, `이름 바꾸기`
  (favourite folders), `즐겨찾기에서 빼기`; drag onto a favourite folder moves the registration. Opening a registered
  vault folder goes to the real folder (Back returns). Context menu `원래 위치로 가기`.
- In the ordinary view: context menu `즐겨찾기에 추가` (submenu: 맨 위 + favourite folders) / `즐겨찾기에서 빼기`, a
  star button in the command bar for the picked items, a small star on registered rows and tiles.
- Texts say that favourites are kept on this PC only and change nothing in the vault.

## 5. Bundle B — transfers (items 4, 5, 6, 10)

### B1 (item 4) time left
- New estimator module: time left = `a × files left + b × bytes left`, `a, b ≥ 0`, fitted to the run's own progress
  samples (non-negative least squares over a sliding window, pulled toward priors while data is thin). Priors: the
  learned values of earlier batches kept in a new file `pace.json` (per direction and transfers level), else pace.ts'
  constants and the first measured rate. The implementer may choose another estimator if it passes the tests below.
- Shown every second: main recomputes at each progress read and smooths (time constant ~15 s, no 30-second holds);
  the renderer counts down between reads. Format: ≥ 1 h `약 h시간 m분`, ≥ 1 min `약 m분 s초`, else `약 s초`.
- The check phase shows its own time left (`확인 중 n / m · 약 …`) from the pairs left and the recent rate.
- Tests: a simulator (N slots, per-file overhead, line rate, optional limit) over small-only, big-only, small-then-big,
  big-then-small, interleaved, and a line that halves midway. After the first 60 s of sending the shown value is within
  ±25 % of the true time left for ≥ 90 % of the seconds (within 120 s after the rate change), and never moves by more
  than 20 % between two seconds otherwise.
- The end-of-batch log line gains the estimate's error at 25/50/75 % progress (numbers only), for later tuning.

### B2 (item 5) every file in flight
- `TransferBatch.current` carries every file on its way (cap 32): name, size, bytes done, percent, speed.
- Batch row: a fold/unfold toggle (folded by default, remembered while the app runs). Unfolded: one line per file with
  its own bar, `done / size`, speed. Main window and the small transfer window. Up and down.

### B3 (item 6) speed — values come from the 12-08 measurement (`raw\2026-12-08-v13\measure-report.md`)
- Content comparison: the `cryptcheck` process gets the measured `--checkers` and Drive pacer flags.
- Remembered verdicts: new file `compared.bin|jsonl` — a hash of (PC path, both sizes, both times, vault path) → same /
  different, no plain names, ≤ 300,000 entries (oldest out). A pair whose values still match is not compared again,
  across batches and restarts.
- When a check would compare more than 200 pairs or longer than about a minute, the batch asks once:
  `이름과 크기가 같고 날짜만 다른 파일이 N개 있습니다. 내용까지 비교하면 약 M분 걸립니다.` → `내용까지 비교` /
  `같은 파일로 보고 건너뛰기`, with `앞으로 묻지 않기`. Setting 설정 > 전송 `날짜만 다른 파일`: 물어보기 (default) /
  항상 내용 비교 / 항상 같은 파일로 보기.
- Performance level, 설정 > 전송 `성능`: 보통 / 빠르게 (default) / 최대 → files at once for small-file lists and for
  big-file lists, checkers, download streams, Drive pacer; each level's text states its memory cost. `빠르게` = the
  fastest measured level without rate-limit answers, `최대` = the fastest measured at all.

### B4 (item 10) last upload place
- `settings.lastUploadSourceDir`: the PC folder of the last pick in `올릴 파일/폴더 고르기`; it is the dialog's
  `defaultPath` next time. UI pref `rememberUploadPlace` (default true), 설정 > 전송 `마지막으로 올린 위치 기억`: off →
  the dialogs open at the system default and the right-click picker starts at the top (`lastUploadFolder` is kept).

## 6. Bundle C — the bin (items 3, 12)

- `src/main/drive/api.ts`: authorised calls to Drive v3. Access token by refresh grant with the credentials the
  expiry question already reads; kept in memory until a minute before it ends; never logged, never in an error.
  Retries with back-off on 429 / 5xx / rate-limit 403; time limits; abortable.
- `src/main/vault/recycleBin.ts` — the only module that writes through it:
  - **list**: `files.list q="trashed = true"` paged; a line = an `explicitlyTrashed` item whose parent chain reaches
    the vault folder's id **and whose parent folder is live** (parents fetched once and cached); names decrypted
    through the vault remote's `decode`; a name that does not decrypt is not the vault's and is left out. Line: name,
    original folder, deleted at (`trashedTime` where Drive gives one for My Drive — to be measured in the real-Drive
    check; else blank), size (decrypted size from the encrypted one; folders none), kind.
    Separately trashed items inside a trashed folder are **not lines of their own**: they belong to the line of the
    top-most trashed folder, like the Windows bin. (A folder deleted in Explorer through X: arrives as every file
    trashed one by one and then the folder — it must read as one line, not thousands. Added 12-08 after the spec's
    first version; controller's call.)
  - **restore**: fresh look at the item (trashed, explicitly, inside the vault, parent live — else
    `원래 폴더가 휴지통에 있습니다. 그 폴더를 먼저 복원해 주세요.`); a live item of that name in the same folder →
    restored as `이름 (복원).확장자` (next free number); then un-trash. A folder comes back with everything under it, separately
    trashed items included: Drive itself does that on un-trash (measured 12-09; the earlier "same run of deletes"
    rule is dropped — keeping older deletes in the bin would mean trashing live items again). The confirm text says
    so. If that leaves two live items of one name in a folder, the later one is renamed by the `(복원)` rule.
    My Drive gives no deletion time (measured): the date column comes from the app's own delete record and is blank
    for deletes made elsewhere (Explorer on X:, the Drive site). The folder is forgotten in the VFS and the list/index are told.
  - **delete for good**: fresh look (trashed, inside the vault, not the vault folder), `files.delete`, then a look
    that it is gone. Folders go with what is in them. Same names are no obstacle.
  - **empty**: every listed top-level line, after a dialog that states the count; progress `n / m`; stops cleanly.
    One `files.delete` per line — never `files.emptyTrash`, which empties the whole Drive's trash, not the vault's.
  - Refusals of v12.4 stay (migration/verify busy, overlapping transfers or pending deletes, one run at a time).
- Guard, tested against an in-memory fake Drive: an id that is live, outside the vault, or the vault folder itself is
  never deleted or changed; doubled folder names (item 12); nested trashed items; the token never appears in a log.
- Screen (replaces the folder-by-folder trash view): side-menu child `휴지통` under `보관함` (and the vault bar button
  goes there). One list, columns 이름 · 원래 위치 · 삭제한 날짜 · 크기 · 종류, sortable, multi-select; commands `복원`,
  `완전히 삭제`, `휴지통 비우기`, `새로 고침`; context menu the same; Delete key = 완전히 삭제 (confirm, focus on 취소).
  Loading shows `휴지통을 읽는 중… n개`. A note line: Google Drive empties its trash after 30 days.
- The old per-folder modules and their tests go once nothing uses them; the undo toast after a delete stays.
- Real Drive check (needs the user's OK, asked separately): in a throwaway folder inside the vault — list, restore
  (plain / name taken / parent in bin), delete (file, folder, two folders of one name with a live third), empty
  restricted to that folder's items; then the folder is deleted for good.

## 7. Order and checks

Measurement (real Drive, read-only for the source tree) runs beside bundle A. Then C, then B (it needs the measured
values). Each bundle: one implementer, report in `raw\2026-12-08-v13\`. Then one whole-branch review, one sandbox
check in a real window (Y:), one fix wave, installer on C:, and the user is asked before installing.
