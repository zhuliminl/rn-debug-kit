import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In `pnpm dev`, the UI socket is proxied to a server started with `npx rn-debug-kit` (or `node packages/server/dist/cli.js`).
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // The protocol package ships CommonJS for Node and Metro; the UI bundles its TypeScript source.
      '@rn-debug-kit/protocol': fileURLToPath(new URL('../protocol/src/index.ts', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/ui': { target: 'ws://localhost:9393', ws: true },
    },
  },
})
