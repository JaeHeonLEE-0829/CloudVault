// Moving onto a same name (v13.1 B), as pure functions: the question asked when picked items meet names the target
// already has, and the line that says what a move with a choice did. Which items clash, and every rule of the move,
// stay in the main process ('vault:moveClashes', 'vault:move'): the question here never lets anything through.
import type { MoveClash, MoveReport } from '../../../shared/types'
import { formatCount } from '../format'
import { folderShowName } from './dragView'

export const CLASH_TITLE = '같은 이름이 있습니다'
export const KEEP_BOTH = '둘 다 두기'
export const MERGE = '합치기'
export const CLASH_CANCEL = '취소'
/** How many names the question lists before it counts the rest. */
const NAMES_SHOWN = 3

/** Whether [합치기] is offered: at least one clash is a folder onto a folder. */
export function canMerge(clashes: readonly MoveClash[]): boolean {
  return clashes.some((c) => c.isDir && c.takenIsDir)
}

/** The question's lines: what clashes (count, first names), what each button does, and that nothing is overwritten. */
export function clashLines(clashes: readonly MoveClash[], target: string): string[] {
  const names = clashes.slice(0, NAMES_SHOWN).map((c) => `‘${c.name}’`)
  const more = clashes.length > NAMES_SHOWN ? ` 외 ${formatCount(clashes.length - NAMES_SHOWN)}개` : ''
  const lines = [
    `‘${folderShowName(target)}’ 폴더에 같은 이름이 있는 항목이 ${formatCount(clashes.length)}개 있습니다: ${names.join(', ')}${more}`,
    `${KEEP_BOTH}: 옮기는 항목의 이름 뒤에 (1) 을 붙입니다.`
  ]
  if (canMerge(clashes)) lines.push(`${MERGE}: 같은 이름의 폴더는 안의 것을 하나로 모으고, 그 밖의 항목은 이름 뒤에 (1) 을 붙입니다.`)
  lines.push('어느 쪽이든 덮어쓰거나 지우는 파일은 없습니다.')
  return lines
}

/** While a move with a choice runs: how many files and folders have gone (a merge's children included). */
export function choiceProgressLine(moved: number): string {
  return `옮기는 중… ${formatCount(moved)}개 옮김`
}

/**
 * What a move with a choice did (`r.done` set), for the status line or, when it stopped part way, the note under the
 * list: `3개 옮김 · 1개는 이름 뒤에 (1)` / `합침: 12개 옮김, 2개는 이름 뒤에 (1)`, the merged folders left because
 * something is still in them, and where it stopped. Null for a move without a choice.
 */
export function choiceLine(r: MoveReport, target: string): string | null {
  const d = r.done
  if (d === undefined) return null
  const where = `‘${folderShowName(target)}’ 폴더`
  const renamed = d.renamed > 0 ? `${formatCount(d.renamed)}개는 이름 뒤에 (1)` : ''
  let line =
    d.choice === 'merge'
      ? `${where}에 합침: ${formatCount(d.items)}개 옮김${renamed ? `, ${renamed}` : ''}`
      : `${where}로 ${formatCount(d.items)}개 옮김${renamed ? ` · ${renamed}` : ''}`
  // Kept: something is still in it, or the drive could not yet be seen to have emptied it; either way it was not removed.
  if (d.kept.length > 0) line += ` · 원래 폴더 ${formatCount(d.kept.length)}개는 지우지 않고 두었습니다`
  if (r.failed) line += `. 여기서 멈췄습니다: ${r.failed.name} — ${r.failed.error} (남은 것은 원래 자리에 있습니다)`
  return line
}
