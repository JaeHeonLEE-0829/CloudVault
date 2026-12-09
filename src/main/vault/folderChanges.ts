// Which vault folders a change of the app's own touched: what a window showing them should read again (v13 A5).
import type { VaultChange } from './recentChanges'

const parentOf = (p: string): string => {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

/** The folders whose direct content changed; a moved or removed folder itself is named too (its content went with it). */
export function changedFolders(c: VaultChange): string[] {
  const out = new Set<string>()
  if (c.kind === 'add') out.add(parentOf(c.entry.path))
  else if (c.kind === 'remove') {
    out.add(parentOf(c.path))
    if (c.isDir) out.add(c.path)
  } else {
    out.add(parentOf(c.from))
    out.add(parentOf(c.to))
    if (c.isDir) {
      out.add(c.from)
      out.add(c.to)
    }
  }
  return [...out]
}
