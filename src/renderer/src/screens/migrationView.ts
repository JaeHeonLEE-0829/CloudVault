// What the migration screen says about moved bytes. Pure, so it can be tested without a window.
import type { MigrationItem } from '../../../shared/types'
import { formatBytes } from '../format'

type Moved = Pick<MigrationItem, 'bytes' | 'movedBefore'>

const totalOf = (i: Moved): number => (i.movedBefore ?? 0) + (i.bytes ?? 0)

/** Everything the listed items moved, over all their runs. */
export function movedTotal(items: readonly Moved[]): number {
  return items.reduce((n, i) => n + totalOf(i), 0)
}

/** An item's moved bytes: over all its runs, with the running (or last) run's own share beside it; null when none. */
export function movedText(item: Moved, running: boolean): string | null {
  if (totalOf(item) <= 0) return null
  if (!item.movedBefore) return `옮긴 용량 ${formatBytes(item.bytes)}`
  return `옮긴 용량 누적 ${formatBytes(totalOf(item))} (${running ? '이번' : '마지막'} 회차 ${formatBytes(item.bytes ?? 0)})`
}
