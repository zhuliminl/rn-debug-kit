# rn-debug-kit

Browser-based network capture, console logs, and scenario-based API mocks for React Native.

This package provides the CLI debug server and web UI. Your app also needs the in-app SDK, [`@rn-debug-kit/client`](https://www.npmjs.com/package/@rn-debug-kit/client).

## Quick start

1. Install both packages as dev dependencies:

```bash
npm install --save-dev rn-debug-kit @rn-debug-kit/client
```

2. Add one line to your app's entry file (`index.js`, or `index.ts` in Expo) before registering the app:

```js
if (__DEV__) {
  require('@rn-debug-kit/client').connect()
}
```

When `connect()` is inside `if (__DEV__)`, release bundles contain no SDK code.

3. Start the server in your project root (opens `http://localhost:9393`):

```bash
npx rn-debug-kit
```

4. Reload the app. Its `fetch`, `XMLHttpRequest`, and axios requests, along with console output and uncaught JS errors, appear in the browser.

## CLI options

```bash
npx rn-debug-kit [options]
```

| Flag | Default | Description |
| --- | --- | --- |
| `-p, --port <port>` | `9393` | Port for the web UI and app connections. Pass the same `port` to `connect()` if changed. |
| `--host <address>` | `0.0.0.0` | Interface to bind (default listens on all interfaces so Wi-Fi devices can connect). |
| `--mocks <file>` | `.rn-debug/mocks.json` | Mock workspace file (relative to current directory). Commit it to share mocks. |
| `--no-open` | — | Do not open the browser automatically. |
| `--no-adb-reverse` | — | Do not run `adb reverse tcp:<port> tcp:<port>` for connected Android devices. |
| `-v, --version` | — | Print the server version. |
| `-h, --help` | — | Show help text. |

## Notes

- Requires Node 18+.
- The web UI and `/ui` WebSocket are served to loopback (`localhost`) only. Only the `/app` WebSocket and `/__mock/` routes accept connections from devices on the network.
- Captured requests and logs stay in memory (up to 2000 requests and 5000 log entries) and are cleared when the server stops.
- `mocks.json` is read when the server starts; edit mocks in the web UI while running, or restart the server after manual edits.
- HAR export redacts auth headers by default (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `X-Auth-Token`, `X-CSRF-Token`), not URLs or bodies.
- Verified on an Android device with the bare React Native example. The Expo example builds and launches on Android but has not been checked end to end yet. iOS and Expo Go have not been tested.

Full documentation, including endpoints, responses, list mode, scenarios, master switch, and client options, is in the [project README](https://github.com/zhuliminl/rn-debug-kit#readme).
