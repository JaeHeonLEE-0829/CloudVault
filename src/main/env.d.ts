/// <reference types="electron-vite/node" />
// Types the `?asset` imports (files copied next to the main bundle).
// Electron's untouched copy of fs (no *.asar handling): the vault rename, and (v13.7) the archive jobs' temp folders.
declare module 'original-fs' {
  const originalFs: typeof import('node:fs')
  export default originalFs
}
