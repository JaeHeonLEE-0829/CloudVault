// Preparing the paths of a right-click request: pure string work, the user's paths are never touched on disk.
import { isAbsoluteWindowsPath, isDriveRoot } from '../transfer/batches'

export type Prepared = { paths: string[]; excludedVault: number; excludedRoots: string[] }

const key = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

function rootLabel(p: string): string {
  const m = /^([A-Za-z]):/.exec(p)
  return m ? `${m[1].toUpperCase()}:\\` : p.replace(/[\\/]+$/, '')
}

/** Absolute paths only; duplicates (case-insensitive) dropped; drive roots set aside; paths on mountPoint's drive letter counted out. */
export function prepareUploadPaths(raw: string[], mountPoint: string): Prepared {
  const mountLetter = /^[A-Za-z]:/.test(mountPoint) ? mountPoint[0].toLowerCase() : undefined
  const seen = new Set<string>()
  const paths: string[] = []
  const excludedRoots: string[] = []
  let excludedVault = 0
  for (const p of raw) {
    if (!isAbsoluteWindowsPath(p) && !isDriveRoot(p)) continue
    const k = key(p)
    if (seen.has(k)) continue
    seen.add(k)
    if (mountLetter !== undefined && /^[A-Za-z]:/.test(p) && p[0].toLowerCase() === mountLetter) {
      excludedVault++
    } else if (isDriveRoot(p)) {
      const label = rootLabel(p)
      if (!excludedRoots.includes(label)) excludedRoots.push(label)
    } else {
      paths.push(p)
    }
  }
  return { paths, excludedVault, excludedRoots }
}

/** The window's note about what was set aside; undefined when nothing was. */
export function preparedNote(p: Prepared): string | undefined {
  const parts: string[] = []
  if (p.excludedVault > 0) parts.push(`이미 보관함에 있는 항목 ${p.excludedVault}개는 뺐습니다.`)
  if (p.excludedRoots.length > 0) parts.push(`드라이브 전체(${p.excludedRoots.join(', ')})는 올릴 수 없어 뺐습니다.`)
  return parts.length > 0 ? parts.join(' ') : undefined
}
