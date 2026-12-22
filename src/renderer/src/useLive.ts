import { useCallback, useEffect, useRef, useState } from 'react'
import type { Events } from '../../shared/types'
import { subscribe } from './api'
import { errorMessage } from './useAction'

export type Live<T> = {
  /** Null until the first answer arrives. */
  state: T | null
  /** Apply a state returned by a `call` (the main process returns the new state from every action). */
  set: (next: T) => void
  /** Why the last load failed, if it did. */
  error: string | null
  /** True once the first load has either answered or failed. */
  settled: boolean
  reload: () => Promise<T | null>
}

/**
 * State owned by the main process: loaded once with `get`, then kept current
 * by the matching push event. `get` must be a stable function (module level).
 */
export function useLive<E extends keyof Events>(event: E, get: () => Promise<Events[E]>): Live<Events[E]> {
  const [state, setState] = useState<Events[E] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [settled, setSettled] = useState(false)
  const version = useRef(0)

  const set = useCallback((next: Events[E]) => {
    version.current++
    setError(null)
    setState(next)
  }, [])

  const reload = useCallback(async (): Promise<Events[E] | null> => {
    const seen = version.current
    try {
      const value = await get()
      setError(null)
      // Anything pushed or applied while we were asking is newer than this answer.
      if (version.current === seen) setState(value)
      return value
    } catch (e) {
      setError(errorMessage(e))
      return null
    } finally {
      setSettled(true)
    }
  }, [get])

  useEffect(() => {
    const unsubscribe = subscribe(event, set)
    void reload()
    return unsubscribe
  }, [event, set, reload])

  return { state, set, error, settled, reload }
}
