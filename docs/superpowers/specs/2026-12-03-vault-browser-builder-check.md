Open questions before planning "vault browser" (v9), ranked

1. Folder rename and folder move: may the invariant in commands.ts be relaxed, and what is the fallback?
   The header of src/main/rclone/commands.ts says the only bulk verb is sync/copy and "never sync/sync or sync/move". The only rc verb that moves a single item is operations/movefile, which works on files only. A server-side folder rename or move through rc is only possible with sync/move (srcFs=folder, dstFs=new folder), which that invariant forbids. The spec says "folders: a command that does a server-side move" but does not say whether adding a narrowly scoped sync/move builder (vault remote only, never MEGA, single folder path) is acceptable.
   It also doesn't say what to do if the test shows the crypt-over-Drive remote cannot do a real server-side folder move: ship rename/move for files only, or fall back to copy and delete? A fallback would be a re-upload, which the spec lists as a failure.
   Why it matters: the answer decides whether folder rename and move are in scope at all, and whether commands.ts's safety contract gets a new, tested exception.

2. How far do the section 11 refusal rules reach?
   remove.ts's refusal() takes one path and has global conditions: migration or verify running, and "leftover" (X: not mounted with unsent files, which blocks everything). The spec says "the same rules" for new folder, rename and move, but does not say:
   - Which paths are checked. For move, is it the source only, or also the destination folder (for example while X: is uploading into it)? For rename, does an unfinished transfer anywhere below the folder block the rename (overlaps() does this)? For new folder, is the parent checked, and does "root" apply? Creating a folder at the vault top must work, but root is refused for delete.
   - Whether the global refusals (busy, leftover) block a harmless new folder. I would assume yes for rename and move, and no for new folder, but that is a guess.
   Why it matters: this decides whether refusal() is reused as is or split into per-operation variants, and what the refusal tests assert.

3. Delete of several items when some are refused.
   Section 10 says "after confirm, each item becomes pending-delete". Refusals come per item (transfer overlap, xdrive). The spec doesn't say whether the batch checks all items first and refuses everything, deletes the allowed ones and reports the rest, or stops at the first refusal. Move says "stop at first failure", but delete is not stated.
   Why it matters: it sets the shape of vault:delete (one call per item or a batch) and the user-visible messages. The wrong choice could delete things the user thought were refused.

4. Rename to a different-case spelling of the same item.
   Section 8 treats names differing only in case as duplicates. Does renaming "abc.txt" to "ABC.txt" count as a duplicate of itself and get refused, or is the item excluded from its own duplicate check? Users will do this often. If it's allowed, Drive may need a two-step rename, or may just accept it.
   Why it matters: the duplicate check and the test cases.

5. Opening arbitrary files with shell.openPath.
   Double-click opens any file in the vault with the default program, including .exe, .bat, .cmd, .lnk, .ps1 and .msi, straight from X:. The spec only handles extension lists for thumbnails. Should executables and scripts be refused, or confirmed first, or opened like any other file?
   Why it matters: it is a small switch, but it is a safety decision the spec didn't make, so I'd rather not guess.

Everything else (thumbnail cache, IPC shapes, menu and selection functions, choice of rc commands for files) is either left to the builder or something I can decide.
