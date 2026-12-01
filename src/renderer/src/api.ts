import type { Api, Events, Result } from '../../shared/types'

type Bridge = {
  invoke: (channel: string, arg?: unknown) => Promise<unknown>
  on: (event: string, cb: (payload: unknown) => void) => () => void
  pathForFile: (file: File) => string
}

const bridge = (window as unknown as { api: Bridge }).api

/** Calls the main process. Throws an Error carrying the (Korean) message on failure. */
export async function call<K extends keyof Api>(
  channel: K,
  ...arg: Api[K][0] extends void ? [] : [Api[K][0]]
): Promise<Api[K][1]> {
  const res = (await bridge.invoke(channel, arg[0])) as Result<Api[K][1]>
  if (!res.ok) throw new Error(res.error)
  return res.value
}

export function subscribe<K extends keyof Events>(event: K, cb: (payload: Events[K]) => void): () => void {
  return bridge.on(event, cb as (p: unknown) => void)
}

export const pathForFile = (file: File): string => bridge.pathForFile(file)
