import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from './api'
import { ACTIONS, type CanRunMap } from './screens/safetyView'

/**
 * What main would refuse right now (safety:canRun) for each button that could cut something short, so a button can be
 * shown disabled with main's own reason. Asked while `active`: a moment after `a` or `b` change (pass the transfer and
 * drive states: a transfer starting or ending changes the answer), and every 5 seconds for what those do not show (a move,
 * a bin run). The handlers check again when a button is pressed; this is only what the screen shows.
 */
export function useCanRun(active: boolean, a?: unknown, b?: unknown): { map: CanRunMap; refresh: () => Promise<void> } {
  const [map, setMap] = useState<CanRunMap>({})
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const next: CanRunMap = {}
    await Promise.all(
      ACTIONS.map(async (action) => {
        try {
          next[action] = await call('safety:canRun', { action })
        } catch {
          /* not told: the button stays usable, and main checks again when it is pressed */
        }
      })
    )
    if (alive.current) setMap(next)
  }, [])

  useEffect(() => {
    if (!active) return
    const t = setTimeout(() => void refresh(), 300)
    return () => clearTimeout(t)
  }, [active, refresh, a, b])

  useEffect(() => {
    if (!active) return
    const t = setInterval(() => void refresh(), 5000)
    return () => clearInterval(t)
  }, [active, refresh])

  return { map, refresh }
}
