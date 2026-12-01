import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Most files start their own rclone daemon: 3 at a time was fastest on the 4-core dev PC (31 s; 4: 32-43 s, 2: 41-55 s).
    maxWorkers: 3
  }
})
