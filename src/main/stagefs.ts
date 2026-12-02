// The fs the staging folder, and files dropped into the vault, are handled with.
//
// Inside Electron, Node's fs presents any file named *.asar as a folder: that is Electron's own archive
// format, and its fs reads into such files. MEGA folders hold them (Electron-based games ship
// resources/app.asar). On 2026-11-27 one stopped the fast path: the finished download never looked
// complete (a folder has no size), and removing it failed with "rm returned EISDIR". Electron's
// untouched copy of fs, "original-fs", treats such a file like any other.
import * as nodeFs from 'node:fs'
import { createRequire } from 'node:module'

export type StageFs = Pick<
  typeof nodeFs,
  'existsSync' | 'mkdirSync' | 'readdirSync' | 'readFileSync' | 'renameSync' | 'rmSync' | 'statfsSync' | 'statSync'
>

/** `electron` is process.versions.electron; `load` loads a module by name. */
export function pickStageFs(electron: string | undefined, load: (id: string) => unknown): StageFs {
  return electron ? (load('original-fs') as StageFs) : nodeFs
}

export const stageFs: StageFs = pickStageFs(process.versions.electron, (id) => createRequire(__filename)(id))
