import { useCallback, useEffect, useRef, useState } from 'react'

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  if (typeof e === 'string' && e) return e
  return '알 수 없는 오류가 발생했습니다.'
}

export type Action<A extends unknown[], R> = {
  /** Runs the action. Resolves to undefined when it failed (see `error`) or was already running. */
  run: (...args: A) => Promise<R | undefined>
  busy: boolean
  error: string | null
  clearError: () => void
}

/**
 * Wraps one user action (usually a `call` to the main process) with the busy
 * flag and inline error text every button needs. A second click while the
 * first is still pending is ignored.
 */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>): Action<A, R> {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(fn)
  const running = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    latest.current = fn
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    if (running.current) return undefined
    running.current = true
    setBusy(true)
    setError(null)
    try {
      return await latest.current(...args)
    } catch (e) {
      if (mounted.current) setError(errorMessage(e))
      return undefined
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }, [])

  const clearError = useCallback(() => setError(null), [])

  return { run, busy, error, clearError }
}
