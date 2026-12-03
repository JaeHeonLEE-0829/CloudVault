// What the main process and a thumbnail worker window say to each other (see main/thumbWorkers.ts).
export const THUMB_WORKER_ARG = '--cloudvault-thumb-worker'
export const THUMB_MAKE = 'thumb:make'
export const THUMB_MADE = 'thumb:made'
export type ThumbJob = { id: number; path: string; px: number }
export type ThumbDone = { id: number; url: string | null }
