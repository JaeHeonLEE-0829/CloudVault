// Name folding shared by the index (main process) and the search box (screen). No Node imports here.

/** The form a name is compared in: width, Unicode form and case folded away. */
export function nameKey(s: string): string {
  return s.normalize('NFKC').toLowerCase()
}

/** The folded words of a query; white space separates them and empty pieces are dropped. */
export function queryWords(q: string): string[] {
  return nameKey(q)
    .split(/\s+/)
    .filter((w) => w !== '')
}

/**
 * How well a matching (already folded) key fits the words, lower first: 0 the key is the whole query, 1 it starts with
 * the first word, 2 the rest. One rule for the index and for the search of one folder.
 */
export function matchRank(key: string, words: readonly string[]): 0 | 1 | 2 {
  if (key === words.join(' ')) return 0
  return key.startsWith(words[0] ?? '') ? 1 : 2
}

/** True when every word is somewhere in the (already folded) key. */
export function matchesWords(key: string, words: readonly string[]): boolean {
  for (const w of words) if (!key.includes(w)) return false
  return true
}
