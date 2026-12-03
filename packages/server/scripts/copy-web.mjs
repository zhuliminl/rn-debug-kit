// Copies the built web UI into dist/web so the published package can serve it.
import { cpSync, existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../../web/dist', import.meta.url))
const target = fileURLToPath(new URL('../dist/web', import.meta.url))

rmSync(target, { recursive: true, force: true })
if (!existsSync(source)) {
  console.warn('copy-web: packages/web/dist not found; the server will run without its UI')
  process.exit(0)
}
cpSync(source, target, { recursive: true })
console.log('copy-web: web UI copied to dist/web')
