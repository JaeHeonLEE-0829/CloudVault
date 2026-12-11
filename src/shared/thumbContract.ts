// What the main process and a thumbnail worker window say to each other (see main/thumbWorkers.ts). A worker gets a
// path (Windows' shell thumbnail of it) or the bytes of a picture file, and answers with the pictures made of it: one
// per size asked, its long side at most that size (never scaled up), WebP. It never gets a URL or a credential.
export const THUMB_WORKER_ARG = '--cloudvault-thumb-worker'
/** Windows' thumbnail of a path (on the drive, or a PC copy at upload), made into pictures. */
export const THUMB_MAKE = 'thumb:make'
/** The bytes of a picture file, decoded by Chromium and made into pictures. */
export const THUMB_DECODE = 'thumb:decode'
/** The answer to either. */
export const THUMB_MADE = 'thumb:made'

/** One picture made: `px` is the size it was asked for, `width` × `height` what it is. */
export type Picture = { px: number; width: number; height: number; type: string; data: Uint8Array }

export type ThumbJob = { id: number; path: string; sizes: number[]; quality: number }
/** `maxPixels` (review S6): a decoded picture bigger than this is dropped at once and answered as not decodable. */
export type DecodeJob = { id: number; bytes: Uint8Array; type: string; sizes: number[]; quality: number; maxPixels?: number }
/**
 * `pictures` null: Windows answered with an empty thumbnail (THUMB_MAKE), or the bytes could not be decoded (THUMB_DECODE).
 * `error`: Windows failed to give a thumbnail (it may work next time), or it gave one that could not be made into pictures.
 */
export type ThumbDone = { id: number; pictures: Picture[] | null; error?: true }
