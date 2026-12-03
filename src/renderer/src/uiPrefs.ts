import { useEffect, useState } from 'react'
import { DEFAULT_UI_PREFS, type UiPrefs } from '../../shared/uiPrefs'
import { call, subscribe } from './api'

/** The current UI preferences: read once from main, then kept in step with 'ui:changed'. */
export function useUiPrefs(): UiPrefs {
  const [prefs, setPrefs] = useState<UiPrefs>(DEFAULT_UI_PREFS)
  useEffect(() => {
    let live = true
    // A change that arrives before the first read is newer than the read: it wins.
    let changed = false
    const off = subscribe('ui:changed', (p) => {
      changed = true
      if (live) setPrefs(p)
    })
    call('ui:get')
      .then((p) => {
        if (live && !changed) setPrefs(p)
      })
      .catch(() => {
        /* the defaults stay */
      })
    return () => {
      live = false
      off()
    }
  }, [])
  return prefs
}

/** Changes some preferences; resolves to the complete, validated prefs main stored. */
export function setUiPrefs(patch: Partial<UiPrefs>): Promise<UiPrefs> {
  return call('ui:set', patch)
}
