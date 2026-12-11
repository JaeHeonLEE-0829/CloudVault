// v13.10 C (review M1, S1): the recent searches of the vault screen, owned by main. The list lives in its own small file
// in the profile, `recent-searches.json`, and NOT in settings.json: settings.json is copied into every backup set (up
// to 14), so a list kept there would outlive 모두 지우기 and turning recording off, and come back with a restore. This
// file is deliberately left out of the backup sets (stateFiles.ts NOT_BACKED_UP) and of the diagnostics, and it is
// deleted when the list is emptied or recording is turned off. The screen only sends operations (add / remove /
// clear); main applies them to the list it holds, so an old copy in a window can never put back what was removed.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { addRecent, cleanRecent, removeRecent, sameRecent, trimRecent } from '../../shared/recentSearches'

export const RECENT_FILE = 'recent-searches.json'

export type RecentPrefs = { searchHistory: boolean; recentMax: number }

export class RecentStore {
  private items: string[] | null = null

  constructor(
    private readonly file: string,
    private readonly prefs: () => RecentPrefs,
    private readonly log: (line: string) => void = () => {}
  ) {}

  /** The list now (read once from the file; kept to the settings: empty while recording is off, at most the count). */
  list(): string[] {
    if (this.items === null) this.items = this.read()
    const p = this.prefs()
    const kept = p.searchHistory ? trimRecent(this.items, p.recentMax) : []
    if (!sameRecent(kept, this.items)) this.save(kept)
    return [...kept]
  }

  /** The query on top (no repeats). Nothing is kept while recording is off. */
  add(query: string): string[] {
    const cur = this.list()
    const p = this.prefs()
    if (!p.searchHistory) return cur
    const next = addRecent(cur, query, p.recentMax)
    if (!sameRecent(next, cur)) this.save(next)
    return [...next]
  }

  remove(query: string): string[] {
    const cur = this.list()
    const next = removeRecent(cur, query)
    if (!sameRecent(next, cur)) this.save(next)
    return [...next]
  }

  clear(): string[] {
    this.list()
    this.save([])
    return []
  }

  /** The settings changed: off empties the list (and deletes the file), a smaller count trims it. */
  sync(): string[] {
    return this.list()
  }

  private read(): string[] {
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return []
    }
    try {
      const raw = JSON.parse(text) as unknown
      return cleanRecent(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { items?: unknown }).items : null)
    } catch {
      // A broken file holds nothing worth keeping: it is dropped (never copied aside: it may hold query text).
      this.removeFile()
      return []
    }
  }

  /** Writes the list (beside, flushed, swapped in); an empty list deletes the file instead. */
  private save(list: string[]): void {
    this.items = [...list]
    if (list.length === 0) {
      this.removeFile()
      return
    }
    const tmp = `${this.file}.tmp`
    try {
      const fd = openSync(tmp, 'w')
      try {
        writeFileSync(fd, JSON.stringify({ version: 1, items: list }))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, this.file)
    } catch (e: any) {
      // Only that it failed: never the text.
      this.log(`최근 검색 저장 실패: ${String(e?.code ?? 'error')}`)
      try {
        rmSync(tmp, { force: true })
      } catch {
        /* nothing more to do */
      }
    }
  }

  private removeFile(): void {
    for (const f of [this.file, `${this.file}.tmp`]) {
      try {
        rmSync(f, { force: true })
      } catch {
        this.log('최근 검색 파일을 지우지 못함')
      }
    }
  }
}
