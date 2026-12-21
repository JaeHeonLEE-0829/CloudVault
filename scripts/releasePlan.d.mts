// Types of scripts/releasePlan.mjs, for the tests.
export function validName(name: string): boolean
export function semverOf(name: string): string | null
export function isBuildLog(name: string): boolean
export function insideDist(root: string, p: string): boolean
export function busyFolders(root: string, names: readonly string[], processes: readonly { exe?: string; cmd?: string }[]): Set<string>
export function planPrune(o: {
  entries: readonly { name: string; dir: boolean }[]
  built: string
  keep?: readonly string[]
  installedHash?: string | null
  asarHash?: Record<string, string | null>
  busy?: ReadonlySet<string>
}): { kept: { name: string; why: string }[]; remove: { name: string; dir: boolean }[] }
export function pruneBlocked(o: { installed: 'missing' | 'read' | 'unreadable'; processesRead: boolean }): string | null
