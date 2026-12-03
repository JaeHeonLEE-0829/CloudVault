import { contextBridge, ipcRenderer, nativeImage, webUtils } from 'electron'
import { THUMB_WORKER_ARG } from '../shared/thumbContract'
import { runThumbWorker } from './thumbWorker'

if (process.argv.includes(THUMB_WORKER_ARG)) {
  // A hidden thumbnail worker window: it makes thumbnails and exposes no api.
  runThumbWorker({ ipcRenderer, nativeImage })
} else {
  contextBridge.exposeInMainWorld('api', {
    invoke: (channel: string, arg?: unknown) => ipcRenderer.invoke(channel, arg),
    on: (event: string, cb: (payload: unknown) => void) => {
      const listener = (_e: unknown, payload: unknown): void => cb(payload)
      ipcRenderer.on(event, listener)
      return () => ipcRenderer.removeListener(event, listener)
    },
    pathForFile: (file: File) => webUtils.getPathForFile(file)
  })
}
