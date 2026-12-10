import { useCallback, useEffect, useRef, useState } from 'react'
import { call } from './api'
import { CAN_RUN_MIN_MS, canRunWait, type CanRunMap } from './screens/safetyView'

/** Asked at least this often while shown, for what the transfer and drive states do not show (a move, a bin run). */
const CAN_RUN_EVERY_MS = 5000

/**
 * What main would refuse right now for each button that could cut something short, so a button can be shown disabled
 * with main's own reason. One call for all buttons (safety:canRunAll, answered from main's memory), while `active`: a
 * moment after `a` or `b` change (pass the transfer and drive states), but never more than once every 2 s, and every 5 s
 * otherwise. The handlers check again, afresh, when a button is pressed; this is only what the screen shows.
 */
export function useCanRun(active: boolean, a?: unknown, b?: unknown): { map: CanRunMap; refresh: () => Promise<void> } {
  const [map, setMap] = useState<CanRunMap>({})
  const alive = useRef(true)
  const lastAt = useRef(0)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    lastAt.current = Date.now()
    try {
      const next = await call('safety:canRunAll')
      if (alive.current) setMap(next)
    } catch {
      /* not told: the buttons stay usable, and main checks again when one is pressed */
    }
  }, [])

  useEffect(() => {
    if (!active) return
    const t = setTimeout(() => void refresh(), canRunWait(lastAt.current, Date.now()))
    return () => clearTimeout(t)
  }, [active, refresh, a, b])

  useEffect(() => {
    if (!active) return
    const t = setInterval(() => {
      if (Date.now() - lastAt.current >= CAN_RUN_MIN_MS) void refresh()
    }, CAN_RUN_EVERY_MS)
    return () => clearInterval(t)
  }, [active, refresh])

  return { map, refresh }
}
