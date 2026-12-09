// The journal of a move that takes more than one step (v13.4 S6): several items, keep-both or merge (vault/move.ts).
// Written to `<profile>\safety\move-journal.json` before the move starts — what was asked, the choice, and how far it
// got as the steps are done — and removed when it ends and its result was told. One found at start is a move the app's
// end cut off; one kept while the app runs is a move rclone's going away cut off. Either is offered to the user:
// [이어서 하기] asks for the same move again without the picked items that went (move.ts `resume`, which also leaves out
// whatever is no longer in its folder), [그대로 두기] removes the journal. It is never resumed without the click.
// The journal holds vault paths and stays in the profile: the diagnostics file only says whether there is one.
import path from 'node:path'
import type { MoveChoice } from '../../shared/types'
import type { MoveNotice } from '../../shared/safety'
import { readJson, removeFile, writeJsonAtomic } from './files'

export const JOURNAL_FILE = 'move-journal.json'
/** Steps are written at most this often (the last one always, at the end): a merge of thousands of files writes little. */
export const JOURNAL_WRITE_MS = 1000

export type MoveJournal = {
  version: 1
  startedAt: number
  paths: string[]
  target: string
  choice: MoveChoice | null
  /** Picked items that went all the way, in the order asked: `paths.slice(0, done)`. */
  done: number
  /** Every file and folder that went, a merge's children included. */
  moved: number
  /** Kept at the end because rclone went away during the move (absent: the app's end cut it off). */
  cut?: 'rclone'
}

/** Whether a move gets a journal: more than one item, or a choice (keep both / merge). */
export const needsJournal = (items: number, choice: MoveChoice | undefined): boolean => items >= 2 || choice !== undefined

export function parseJournal(raw: unknown): MoveJournal | null {
  const j = raw as MoveJournal | null
  if (!j || typeof j !== 'object' || j.version !== 1 || !Array.isArray(j.paths) || typeof j.target !== 'string') return null
  const paths = j.paths.filter((p): p is string => typeof p === 'string' && p !== '')
  if (paths.length === 0) return null
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
  return {
    version: 1,
    startedAt: num(j.startedAt),
    paths,
    target: j.target,
    choice: j.choice === 'keepBoth' || j.choice === 'merge' ? j.choice : null,
    done: Math.min(num(j.done), paths.length),
    moved: num(j.moved),
    ...(j.cut === 'rclone' ? { cut: 'rclone' as const } : {})
  }
}

/** What the notice says: "지난번 옮기기가 도중에 끊겼습니다: n개 중 k개 완료". */
export function noticeOf(j: MoveJournal): MoveNotice {
  return {
    total: j.paths.length,
    done: j.done,
    moved: j.moved,
    choice: j.choice,
    target: j.target,
    startedAt: j.startedAt,
    cut: j.cut === 'rclone' ? 'rclone' : 'crash'
  }
}

/** The picked items a resume asks for again: those not known to have gone (the one under way at the cut included). */
export const remainingPaths = (j: MoveJournal): string[] => j.paths.slice(j.done)

/** One move's journal while it runs. */
export type JournalRun = {
  /** After an item went: `done` picked items, `moved` files and folders in all. */
  step(done: number, moved: number): void
  /** The move ended and its result was told: the journal goes, unless `keep` (rclone went away meanwhile). */
  end(o: { keep: boolean }): void
}

export class MoveJournalFile {
  readonly file: string

  constructor(
    dir: string,
    private readonly o: { now?: () => number; writeMs?: number; log?: (line: string) => void } = {}
  ) {
    this.file = path.join(dir, JOURNAL_FILE)
  }

  read(): MoveJournal | null {
    return parseJournal(readJson(this.file))
  }

  remove(): void {
    removeFile(this.file)
  }

  private write(j: MoveJournal): void {
    try {
      writeJsonAtomic(this.file, j)
    } catch (e) {
      // A move is never stopped because its journal could not be written; the code only (the text names the folder).
      try {
        this.o.log?.(`옮기기 기록 저장 실패: ${String((e as NodeJS.ErrnoException | null)?.code ?? 'error')}`)
      } catch {
        /* nothing more to do */
      }
    }
  }

  /** Writes the journal of a move about to start (replacing any older one) and returns its handle. */
  begin(req: { paths: readonly string[]; target: string; choice?: MoveChoice }): JournalRun {
    const now = this.o.now ?? Date.now
    const j: MoveJournal = { version: 1, startedAt: now(), paths: [...req.paths], target: req.target, choice: req.choice ?? null, done: 0, moved: 0 }
    this.write(j)
    let writtenAt = now()
    let timer: ReturnType<typeof setTimeout> | null = null
    let ended = false
    const flush = (): void => {
      timer = null
      if (ended) return
      writtenAt = now()
      this.write(j)
    }
    return {
      step: (done, moved) => {
        if (ended) return
        j.done = Math.max(j.done, Math.min(done, j.paths.length))
        j.moved = Math.max(j.moved, moved)
        const wait = (this.o.writeMs ?? JOURNAL_WRITE_MS) - (now() - writtenAt)
        if (wait <= 0) flush()
        else timer ??= setTimeout(flush, wait)
      },
      end: ({ keep }) => {
        if (ended) return
        ended = true
        if (timer) clearTimeout(timer)
        if (keep) this.write({ ...j, cut: 'rclone' })
        else this.remove()
      }
    }
  }
}
