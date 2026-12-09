// The vault's names for the bin (v13 bundle C): stored (encrypted) names turned into the vault's own and back, through
// the vault remote's `decode` / `encode` (rclone 1.76, measured 2026-12-08: `decode` answers one name per argument, fails
// as a whole when any one does not decrypt, takes 2000 names in milliseconds, and answers '' for ''). A name that does
// not decrypt is not the vault's: null.
import type { RcCaller } from '../rclone/client'

const BATCH = 1000

export class BinNames {
  private known = new Map<string, string | null>()

  constructor(
    private rc: () => RcCaller,
    private vaultRemote: string
  ) {}

  /** The vault's name of each stored name (one path segment each); null for one that is not the vault's. */
  async decode(stored: Iterable<string>): Promise<Map<string, string | null>> {
    const todo: string[] = []
    for (const s of new Set(stored)) {
      if (this.known.has(s)) continue
      // Nothing to ask for these: rclone would answer '' for '' and decode a path piece by piece.
      if (s === '' || s.includes('/')) this.known.set(s, null)
      else todo.push(s)
    }
    for (let i = 0; i < todo.length; i += BATCH) await this.batch(todo.slice(i, i + BATCH))
    const out = new Map<string, string | null>()
    for (const s of new Set(stored)) out.set(s, this.known.get(s) ?? null)
    return out
  }

  /** One call for all; when it fails, each half on its own, down to the single name that does not decrypt. */
  private async batch(names: string[]): Promise<void> {
    if (names.length === 0) return
    let result: unknown
    try {
      result = (await this.rc()<{ result?: unknown }>('backend/command', { command: 'decode', fs: `${this.vaultRemote}:`, arg: names }))?.result
    } catch (e) {
      if (names.length === 1) {
        // rclone's own refusal of this one name; anything else (rclone is away) is not a verdict on the name.
        if (/decrypt|decode|base32|base64|illegal|invalid|too short|not a multiple/i.test(e instanceof Error ? e.message : '')) {
          this.known.set(names[0], null)
          return
        }
        throw e
      }
      const half = Math.ceil(names.length / 2)
      await this.batch(names.slice(0, half))
      await this.batch(names.slice(half))
      return
    }
    if (!Array.isArray(result) || result.length !== names.length) throw new Error('decode: unexpected answer')
    names.forEach((n, i) => {
      const plain = result[i]
      this.known.set(n, typeof plain === 'string' && plain !== '' && !/[/\\]/.test(plain) && plain !== '.' && plain !== '..' ? plain : null)
    })
  }

  /** The stored name of one vault name. */
  async encode(name: string): Promise<string> {
    const r = await this.rc()<{ result?: unknown }>('backend/command', { command: 'encode', fs: `${this.vaultRemote}:`, arg: [name] })
    const stored = Array.isArray(r?.result) ? r.result[0] : undefined
    if (typeof stored !== 'string' || stored === '' || stored.includes('/')) throw new Error('encode: unexpected answer')
    this.known.set(stored, name)
    return stored
  }
}
