import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    // Tests run against source, so they don't depend on build order.
    alias: {
      '@rn-debug-kit/protocol': resolve(__dirname, 'packages/protocol/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
  },
})
