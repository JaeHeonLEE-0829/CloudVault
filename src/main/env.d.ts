/// <reference types="electron-vite/node" />
// Types the `?asset` imports (files copied next to the main bundle).
// Electron's untouched copy of fs (no *.asar handling); only what the vault rename uses.
declare module 'original-fs' {
  const originalFs: { promises: { rename(from: string, to: string): Promise<void> } }
  export default originalFs
}
