// The reason a failed batch shows. rclone's own sentence stays as it is (it is not translated: its meaning must not
// change); only two things that mean nothing to the user are taken out before it is kept in the batch.

/** The piece the app adds to a connection string so that rclone has not seen the string before (commands.ts, freshNonce). */
const NONCE_PIECE = /,description=cv-[0-9a-z]+-[0-9a-z]+(?=[,:"]|$)/g

/**
 * `text` without the long-path head of Windows paths (`\\?\C:\…` -> `C:\…`, `\\?\UNC\server\…` -> `\\server\…`, and
 * the same with forward slashes, as rclone names a local folder) and without the `description=cv-…` piece of the
 * app's connection strings.
 */
export function shownError(text: string): string {
  return text
    .replace(/\\\\\?\\UNC\\/g, '\\\\')
    .replace(/\\\\\?\\/g, '')
    .replace(/\/\/\?\/UNC\//g, '//')
    .replace(/\/\/\?\//g, '')
    .replace(NONCE_PIECE, '')
}
