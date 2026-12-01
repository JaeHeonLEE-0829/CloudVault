import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // 4-core dev PC: 3 files at once = 34-38 s with CPU never saturated; 4 = 32-34 s but saturates at times; 2 = 50-60 s.
    maxWorkers: 3
  }
})
