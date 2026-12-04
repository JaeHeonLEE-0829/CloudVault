import { useEffect, useState } from 'react'
import { call } from './api'

/** The last answer, so that a screen opened later shows its texts at once. */
let last: string | null = null

/**
 * The vault's drive as the user knows it ('X:'), for the texts that name it. Null until the main process has answered:
 * a text that needs the letter waits for it (there is no built-in letter to fall back to). Asked again each time
 * `active` turns true, so a letter changed in the settings shows the next time the screen is opened.
 */
export function useDriveLetter(active = true): string | null {
  const [letter, setLetter] = useState<string | null>(last)
  useEffect(() => {
    if (!active) return
    let mounted = true
    void call('vault:driveLetter')
      .then((l) => {
        last = l
        if (mounted) setLetter(l)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [active])
  return letter
}
