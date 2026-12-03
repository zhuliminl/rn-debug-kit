#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { keepAdbReverse } from './adb'
import { DEFAULT_PORT, PROTOCOL_VERSION, SERVER_VERSION, startServer } from './index'

const HELP = `Usage: rn-debug-kit [options]

Options:
  -p, --port <port>   Port for the web UI and app connections (default ${DEFAULT_PORT})
  --host <address>    Interface to listen on (default 0.0.0.0)
  --mocks <file>      Mock workspace file (default .rn-debug/mocks.json in the current directory)
  --no-open           Don't open the browser
  --no-adb-reverse    Don't run "adb reverse" for connected Android devices
  -v, --version       Print the version
  -h, --help          Show this help
`

interface CliOptions {
  port: number
  host: string
  open: boolean
  adbReverse: boolean
  mocksFile: string
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    port: DEFAULT_PORT,
    host: '0.0.0.0',
    open: true,
    adbReverse: true,
    mocksFile: path.resolve(process.cwd(), '.rn-debug', 'mocks.json'),
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const [flag, inline] = arg.includes('=') ? arg.split(/=(.*)/s, 2) : [arg, undefined]
    const value = () => {
      const v = inline ?? argv[++i]
      if (v === undefined) fail(`${flag} needs a value`)
      return v
    }
    switch (flag) {
      case '-p':
      case '--port': {
        const port = Number(value())
        if (!Number.isInteger(port) || port < 1 || port > 65535) fail('port must be an integer between 1 and 65535')
        options.port = port
        break
      }
      case '--host':
        options.host = value()
        break
      case '--mocks':
        options.mocksFile = path.resolve(value())
        break
      case '--no-open':
        options.open = false
        break
      case '--no-adb-reverse':
        options.adbReverse = false
        break
      case '-v':
      case '--version':
        console.log(SERVER_VERSION)
        process.exit(0)
      case '-h':
      case '--help':
        console.log(HELP)
        process.exit(0)
      default:
        fail(`unknown option ${arg}`)
    }
  }
  return options
}

function fail(message: string): never {
  console.error(`rn-debug-kit: ${message}\n\n${HELP}`)
  process.exit(1)
}

function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((i): i is NonNullable<typeof i> => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address)
}

function openBrowser(url: string) {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]]
  try {
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  } catch {
    // Opening the browser is a convenience only.
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  let server
  try {
    server = await startServer({ port: options.port, host: options.host, webRoot: path.join(__dirname, 'web'), mocksFile: options.mocksFile })
  } catch (error: any) {
    if (error?.code === 'EADDRINUSE') {
      fail(`port ${options.port} is already in use. Stop the other process or pick another port with --port (and pass the same port to connect()).`)
    }
    throw error
  }

  const url = `http://localhost:${server.port}`
  console.log(`rn-debug-kit ${SERVER_VERSION} (protocol v${PROTOCOL_VERSION})`)
  console.log(`  Web UI:  ${url}`)
  const lan = lanAddresses()
  if (lan.length) console.log(`  Devices: ws://${lan[0]}:${server.port}/app${lan.length > 1 ? ` (also ${lan.slice(1).join(', ')})` : ''}`)
  console.log('  The SDK finds this machine from the Metro bundle URL; no IP setup needed.')
  if (server.port !== DEFAULT_PORT) {
    console.log(`  Custom port: in your app, call connect({ port: ${server.port} })`)
  }
  console.log(`  Mocks:   ${server.mocks.file}`)
  if (server.mocks.current.loadError) console.warn(`  ⚠ ${server.mocks.current.loadError}. Mocks are read-only until it's fixed.`)

  const stopAdb = options.adbReverse ? keepAdbReverse(server.port) : () => {}
  if (options.open) openBrowser(url)

  const shutdown = () => {
    stopAdb()
    server.close().finally(() => process.exit(0))
    setTimeout(() => process.exit(0), 2_000).unref()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
