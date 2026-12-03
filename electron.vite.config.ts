import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // original-fs is Electron's own module: left to Electron to resolve at run time.
  main: { build: { rolldownOptions: { external: ['original-fs'] } } },
  preload: {},
  renderer: { plugins: [react()] }
})
