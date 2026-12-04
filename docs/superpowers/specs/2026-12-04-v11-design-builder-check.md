# v11 design - builder check (questions still open, ranked)

Read: the v11 design doc plus HANDOFF "v10.1" / "v10" sections only. No other files were read.

## 1. How do the index's three writers avoid overwriting each other?
Section 7 has three writers: the full rebuild (first run, daily, [색인 새로 고침]; takes minutes), the instant edits (upload/delete/move/rename/new folder/restore/X: files), and "when a folder is opened, fit the index to that folder's listing". The doc does not say what wins when they overlap.
- A rebuild that started before a delete or upload and finishes after it will bring back the deleted item or lose the new one.
- A folder-open listing that "fits" the index to the folder (deleting entries not in the listing) can drop items the app just uploaded or moved in. Drive may not show them yet, which is the same eventual-consistency problem section 4 describes.
- It also matters whether a delete still waiting to be sent counts as removed.
The answer decides the index's data model: a generation or timestamp per entry, a journal replayed over the rebuild result, or a lock/queue. It also decides whether the folder-open "fit" may delete entries at all, or only add and update. A wrong guess gives ghost or missing search results that the user cannot explain.

## 2. Section 4: how long does an app-made item stay in the list, and what is "done" when the real Drive cannot be tested?
- The root cause is unknown ("원인을 조사해"). It only appears on the real Drive, and only the test drive (Y:) is available. The plan cannot have a task that verifies the fix.
- When does an app-made item that the re-read list still lacks leave the list? "다음 읽기에서 맞춘다" does not say. It could be dropped on the next read that lacks it, kept for N seconds or reads, or kept until it appears.
- Dropping it on the first read that lacks it brings back the original bug. Keeping it forever shows ghosts when the item is deleted elsewhere.
- Does this "pending overlay" also feed the search index (question 1), and does it apply to rename, move and upload as well as new folder?
The answer sets the acceptance test, and the real-Drive work probably becomes a manual check by the user.

## 3. What invalidates the index, and what happens when a build is interrupted?
Not stated:
- App quit or crash during the first build (minutes long). Does it resume, restart, or discard a partial index? Can the partial index be searched? The doc's "색인이 아직 없을 때" text implies not.
- Disconnect, a different Google account or vault, or a changed crypt password/remote. Is the index tied to a vault identity and thrown away on mismatch? Otherwise it shows another vault's names.
- Offline or X: not connected. Can search use the old index? It is stale but usable, and the settings line shows only "색인 <n>개 · <날짜>".
- Corrupt or unreadable index files. Rebuild silently, or show the error text?
- Rebuild load on a big vault. About 260k entries means about 139 s of listing. Should it be throttled or paused while transfers run, to avoid Drive API quota trouble? The doc says only "읽기만" and "전송이 돌고 있어도 된다".
These decide the file format (single file or SQLite), whether the index needs a vault-identity header, and the failure paths in the plan.

## 4. Section 1 layout rules conflict at small window heights, and error placement is unclear
- "화면 전체는 굴러가지 않는다" conflicts with "창 높이가 작아도 목록은 최소 6줄". If the window is shorter than the fixed rows plus 6 list rows, either something overflows (the window scrolls) or the window minimum height must rise. Which is intended? Section 3 scales the minimum size with zoom, so this interacts with it at 125-150%.
- "경고·오류도 이 줄에" (the connection line) versus "아래 줄들 (삭제 예정, 오류, …)". Which errors go on the connection line (X: connection and warning only?) and which stay below (action errors such as rename failed)? A wrong guess changes the layout and the existing tests that look for those texts.

## 5. Back/forward semantics for stale history entries
Not stated: what [뒤로]/[앞으로] does when the remembered folder was since deleted, renamed or moved (go to the nearest existing parent, show an error, or skip the entry). Also how a search-result entry is stored in the history: query only, or query plus scroll and selection. "검색 결과에서 항목으로 간 뒤 [뒤로] 는 검색 결과로 돌아온다" assumes it exists. If the index changed in between, the results may differ. Lowest priority: a reasonable default (fall back to the nearest existing parent, restore the query) would probably be fine, but I am not sure the user would agree.
