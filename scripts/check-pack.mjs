#!/usr/bin/env node
// Packs every publishable package the way `pnpm publish` would and checks the
// tarballs: expected files present, nothing unexpected, no workspace: ranges left.
// Run after `pnpm build`.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const packages = {
  'packages/protocol': { required: ['package/dist/index.js', 'package/dist/index.d.ts', 'package/dist/mock.js'] },
  'packages/client': { required: ['package/dist/index.js', 'package/dist/index.d.ts', 'package/dist/network.js', 'package/dist/mocks.js'] },
  'packages/server': { required: ['package/dist/cli.js', 'package/dist/index.js', 'package/dist/web/index.html'] },
}
const allowed = [/^package\/package\.json$/, /^package\/README\.md$/, /^package\/LICENSE$/, /^package\/dist\//]

const out = mkdtempSync(path.join(tmpdir(), 'rdk-pack-'))
let failed = false
try {
  for (const [dir, { required }] of Object.entries(packages)) {
    execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: dir, stdio: 'pipe' })
    const tarball = readdirSync(out).find((f) => f.endsWith('.tgz') && !f.startsWith('done-'))
    const tgz = path.join(out, tarball)
    const files = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).trim().split('\n')
    const manifest = JSON.parse(execFileSync('tar', ['-xzOf', tgz, 'package/package.json'], { encoding: 'utf8' }))
    const problems = []
    for (const f of required) if (!files.includes(f)) problems.push(`missing ${f}`)
    for (const f of files) if (!allowed.some((re) => re.test(f))) problems.push(`unexpected ${f}`)
    for (const f of ['package/README.md', 'package/LICENSE']) if (!files.includes(f)) problems.push(`missing ${f}`)
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) {
        if (String(range).startsWith('workspace:')) problems.push(`${field}.${name} is still ${range}`)
      }
    }
    if (files.some((f) => f.endsWith('.map'))) problems.push('contains source maps')
    console.log(`${problems.length ? '✗' : '✓'} ${manifest.name}@${manifest.version} — ${files.length} files`)
    for (const p of problems) console.log(`    ${p}`)
    failed ||= problems.length > 0
    rmSync(tgz)
  }
} finally {
  rmSync(out, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
