# rn-debug-kit

English | [简体中文](README.zh-CN.md)

Network capture, console logs, and scenario-based API mocks for React Native, viewed in your browser.

- **One-line setup.** Pure JavaScript with no native code, no `pod install`, and no native rebuild. Targets React Native 0.68+ and Expo.
- **Dev only.** When `connect()` is inside `if (__DEV__)`, release bundles contain no SDK code.
- **Automatic host discovery.** The SDK reads the Metro bundle URL and connects to that host, covering simulators, emulators, Wi-Fi devices, and USB Android devices.
- **Shareable scenario mocks.** Group endpoint responses into scenarios and switch them with one click. Mocks are stored as JSON in your repository.
- **Coexists with other tools.** Patches `XMLHttpRequest.prototype` directly instead of taking over React Native's single `XHRInterceptor` slot.

> **Status:** Version 0.1.0 is prepared but not yet published to npm. To try it from this repository, use the [bare React Native example](examples/bare-rn) or the [Expo example](examples/expo-app).

## Quick start

**1. Install** (as dev dependencies; nothing ships in release builds):

```bash
npm install --save-dev @rn-debug-kit/client rn-debug-kit
```

**2. Add one line** to your app's entry file (`index.js`, or `index.ts` in Expo), before the app is registered:

```js
if (__DEV__) {
  require('@rn-debug-kit/client').connect()
}
```

**3. Start the debug server** in your project root. It listens on port `9393` by default and opens the web UI at `http://localhost:9393`:

```bash
npx rn-debug-kit
```

**4. Reload the app.** Its `fetch`, `XMLHttpRequest`, and axios requests, along with console output and uncaught errors, appear in the browser.

## Web UI

By default, the web UI shows Network and Console in a split view. You can drag the divider to resize, switch between stacked and side-by-side layouts, or view a single panel at a time.

- **Network:** Inspect status, method, URL, timing, size, headers, request body, and response body. JSON bodies are formatted automatically. Bodies larger than `inlineBodyLimit` (256 KB by default) are truncated inline and can be loaded in full on demand. Copy any request as cURL or copy its URL.
- **Console:** View `console.debug`, `console.log`, `console.info`, `console.warn`, `console.error`, and uncaught JS errors. Filter by level or search text. Selecting a request in Network highlights the logs written by that app while the request was in flight.
- **Multi-app support:** Switch between connected app sessions or view all apps together.

## Mocks

Open **Mocks** in the web UI, or select a captured request in Network and click **Mock this response**.

- **Endpoint:** Defines which requests to intercept by HTTP method (or `*` for any), path (exact, glob pattern such as `/users/*` or `/api/**`, or regex), and query (`ignore`, `contains`, or `exact`). Each endpoint holds one or more **responses**.
- **Response:** Defines a status code (`200`–`599`), optional delay (`0`–`60000` ms), headers, and body.
- **List mode:** Each endpoint uses the single response selected on it (or none if turned off).
- **Scenario:** A named set of endpoint-to-response choices (for example, "Happy path", "Errors", or "Slow network"). Applying a scenario switches all of its endpoints at once. While a scenario is running, only its enabled endpoints are mocked; all other requests go to the real server.
- **Master switch:** Turns all mocking off without changing your endpoints, list mode selections, or scenarios.

Changes take effect on the next request without reloading the app. Mocked requests keep their original URL in Network and display a **Mock** badge.

### Storage

Mocks are saved as pretty-printed JSON in `.rn-debug/mocks.json` inside the directory where you started the server (override with `--mocks <file>`). The file is created on the first save and is meant to be committed to version control. See [examples/bare-rn/.rn-debug/mocks.json](examples/bare-rn/.rn-debug/mocks.json) for an example.

### How mocking works

The server pushes compiled rules to connected apps on connect and after every save. When a request matches a rule, the SDK diverts it to `http://<host>:<port>/__mock/<endpointId>` with its original method, headers, and body. Right after app start-up, requests wait up to `mockStartupWaitMs` (default `1000` ms, once) for the initial rule set so start-up calls can be mocked too.

## Export as HAR

Click **Export HAR** in the Network toolbar to download the currently listed requests (after filtering) as a HAR 1.2 file compatible with Chrome DevTools, Charles, and Proxyman.

- **Redact auth headers** is on by default and replaces values of `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `X-Auth-Token`, and `X-CSRF-Token` with `[redacted]`.
- Redaction covers those headers only. It does **not** redact URLs (such as `?access_token=...`) or request and response bodies. Review the file before sharing it.
- Full bodies that were loaded on demand are included. Truncated bodies are exported as captured with a comment. Body sizes are in bytes; the HTTP version is not captured and is left empty.

## Connection and ports

### How the app finds the server

The SDK reads the Metro bundle URL (`SourceCode.scriptURL`) and connects to that same host on port `9393`:

| Environment | Bundle host | Why it works |
| --- | --- | --- |
| iOS simulator | `localhost` | Simulator shares the Mac network |
| Android emulator | `10.0.2.2` | Emulator routes `10.0.2.2` to the host machine |
| Device on Wi-Fi | Dev machine LAN IP | Server listens on `0.0.0.0` by default |
| Android device over USB | `localhost` | Server runs `adb reverse tcp:<port> tcp:<port>` automatically |

If your setup requires a different address, pass `host` (and `port`) to `connect()`.

### Custom ports

- **Metro on a custom port** (for example, `react-native start --port 8088`): No configuration needed. The SDK takes only the host from the bundle URL and ignores traffic to that Metro origin.
- **Debug server on a custom port:** Start the server with `npx rn-debug-kit --port 9494` and pass the same port to `connect({ port: 9494 })`. The server maintains `adb reverse` for that port.
- **Connection diagnostics:** If the server is unreachable after 3 attempts, the SDK logs one hint to the Metro terminal via `console.log` (avoiding a LogBox warning in the app) showing the URL it tried.

## Client API

### `connect(options)`

Call once in dev builds. Calling `connect()` again while already connected returns the existing connection.

| Option | Default | Description |
| --- | --- | --- |
| `host` | Metro bundle host, else `'localhost'` | Dev machine address |
| `port` | `9393` | Debug server port; must match `--port` |
| `appName` | `'React Native app'` | Label shown in the web UI |
| `ignoreUrls` | `[]` | Strings (substring match) or `RegExp` patterns of URLs to skip. Metro and the debug server are always ignored. |
| `network` | `true` | Capture `XMLHttpRequest` and `fetch` traffic |
| `console` | `true` | Capture `console.*` output and uncaught JS errors |
| `inlineBodyLimit` | `262144` (256 KB) | Character limit for inline bodies; longer bodies are truncated and loaded on demand |
| `mocks` | `true` | Divert matching requests to configured mocks |
| `mockStartupWaitMs` | `1000` | Maximum milliseconds start-up requests wait once for initial mock rules (`0` disables) |

`connect()` returns a `Connection` object with `{ url, connected, disconnect() }`. Calling `disconnect()` stops capture, restores patched globals, and closes the WebSocket.

### `log(source, level, ...args)`

```js
require('@rn-debug-kit/client').log('auth', 'info', 'Session refreshed')
```

Sends a log entry with a custom source label to the web UI without printing to the device console. Does nothing until `connect()` has been called.

## Server CLI

```bash
npx rn-debug-kit [options]
```

| Flag | Default | Description |
| --- | --- | --- |
| `-p, --port <port>` | `9393` | Port for the web UI and app connections |
| `--host <address>` | `0.0.0.0` | Network interface to bind |
| `--mocks <file>` | `.rn-debug/mocks.json` | Path to the mock workspace file (relative to current directory) |
| `--no-open` | — | Do not open the browser automatically |
| `--no-adb-reverse` | — | Do not run `adb reverse` for connected Android devices |
| `-v, --version` | — | Print the server version |
| `-h, --help` | — | Show help text |

The web UI and `/ui` socket are served to loopback (`localhost`) only. Only the `/app` socket and `/__mock/` routes accept connections from other devices on the network. Captured requests and logs are kept in memory (up to 2000 requests and 5000 log entries by default) and are cleared when the server stops.

## Known limitations and verification status

- **Testing status:** Verified on an Android 12 device with the bare React Native example (network capture, console and mocks). The Expo example builds and launches on the same device, but capture in it has not been checked end to end yet. iOS and Expo Go have not been tested.
- **Unhandled promise rejections:** Not captured yet. Uncaught JS errors are captured.
- **WebSocket traffic:** Not captured.
- **Binary bodies:** Images, protobuf, and other binary payloads are recorded by content type and size only, and cannot be mocked.
- **Mock matching:** Matches HTTP method, path, and query parameters only. Request headers and request bodies are not matched.
- **HAR redaction:** Covers auth headers only, not URLs or bodies.
- **Editing `mocks.json` by hand:** `mocks.json` is read when the server starts. Edit mocks in the web UI while the server is running, or restart the server after editing the file manually.

## Packages

| Package | Description |
| --- | --- |
| [`@rn-debug-kit/protocol`](packages/protocol) | Versioned wire protocol and mock workspace model shared by all packages |
| [`@rn-debug-kit/client`](packages/client) | In-app SDK |
| [`rn-debug-kit`](packages/server) | CLI debug server and bundled web UI |
| [`@rn-debug-kit/web`](packages/web) | Web UI source (private; bundled into `rn-debug-kit`) |

## Development

Requires Node 18+ and pnpm 9 (`corepack enable`). The example apps require Node 22.11+ and run Metro on port `8088` so port `8081` stays free.

```bash
pnpm install
pnpm build
pnpm test
```

For web UI development, start the server (`node packages/server/dist/cli.js --no-open`) and run `pnpm --filter @rn-debug-kit/web dev`. Vite proxies `/ui` to `ws://localhost:9393`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design details and [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## License

[MIT](LICENSE)
