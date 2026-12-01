// Vault paths that come from the window are checked in the main process before the transfer queue sees them.

/**
 * A path inside the vault as the queue takes it: '/'-separated and relative to the vault root, '' for the root
 * itself. No segment is empty, '.' or '..', and there is no '\' (a Windows path). A ':' is part of a name (the
 * vault came from MEGA, whose names may hold one): the queue puts the remote in front of every vault path, and
 * rclone reads only the first ':' as the separator.
 */
export function isVaultPath(p: unknown): p is string {
  if (typeof p !== 'string') return false
  if (p === '') return true
  if (p.includes('\\')) return false
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
}
