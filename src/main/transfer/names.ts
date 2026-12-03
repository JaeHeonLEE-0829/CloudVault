// New names for 'keep both': the copy of a conflicting file goes beside it as "name (n).ext". Names are
// compared by the pairing rule (pairKey), as rclone pairs them when one side is Windows-local.

/** One side is always local Windows, so rclone pairs names after NFC normalization, ignoring letter case. */
export function pairKey(rel: string): string {
  return rel.normalize('NFC').toLowerCase()
}

/** 'a/b.txt' -> 'a/b (n).txt'. A name without an extension (a leading dot starts no extension) ends in ' (n)'. */
export function numbered(rel: string, n: number): string {
  const dot = rel.lastIndexOf('.')
  return dot > rel.lastIndexOf('/') + 1 ? `${rel.slice(0, dot)} (${n})${rel.slice(dot)}` : `${rel} (${n})`
}

/** Names (paths) compared by the pairing rule. */
export class NameSet {
  private keys = new Set<string>()

  constructor(names: Iterable<string> = []) {
    for (const name of names) this.add(name)
  }

  add(name: string): void {
    this.keys.add(pairKey(name))
  }

  has(name: string): boolean {
    return this.keys.has(pairKey(name))
  }
}

/**
 * The first numbered(`rel`, n), n = 2, 3 ..., that is not in `taken` and, asked only for names not taken,
 * not on the receiving side (`there`).
 */
export async function freeName(rel: string, taken: NameSet, there: (name: string) => Promise<boolean>): Promise<string> {
  for (let n = 2; ; n++) {
    const name = numbered(rel, n)
    if (!taken.has(name) && !(await there(name))) return name
  }
}
