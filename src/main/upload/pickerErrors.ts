// What the picker window's folder channels (upload:listFolders, vault:mkdir) say when rclone fails: its reason, without
// the Drive file ids and encrypted names that Google's and rclone's text can carry, since handle() writes whatever a
// channel throws to app.log. Whoever reads the reason for what it means (blockerOf) reads the raw text first.

/** `text` with every run of 25 or more letters, digits, '_' or '-' (a Drive file id, an encrypted name) made '…'. */
export function withoutIds(text: string): string {
  return text.replace(/[A-Za-z0-9_-]{25,}/g, '…')
}

/** upload:listFolders' failure, rclone's reason without ids. */
export const listFailed = (why: string): string => `폴더 목록을 읽지 못했습니다: ${withoutIds(why)}`

/** vault:mkdir's failure, rclone's reason without ids. */
export const mkdirFailed = (why: string): string => `폴더를 만들지 못했습니다: ${withoutIds(why)}`
