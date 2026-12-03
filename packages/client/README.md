# @rn-debug-kit/client

In-app SDK for [rn-debug-kit](https://www.npmjs.com/package/rn-debug-kit). Captures network traffic and console logs from a React Native app and routes matching requests to mocks configured in the rn-debug-kit web UI.

Pure JavaScript, no native code, no `pod install`, and no native rebuild. Targets React Native 0.68+ and Expo.

## Quick start

Install as dev dependencies:

```bash
npm install --save-dev @rn-debug-kit/client rn-debug-kit
```

Add one line to your app's entry file (`index.js`, or `index.ts` in Expo) before registering the app:

```js
if (__DEV__) {
  require('@rn-debug-kit/client').connect()
}
```

Start the debug server in your project root (default port `9393`):

```bash
npx rn-debug-kit
```

Reload the app. When `connect()` is inside `if (__DEV__)`, release bundles contain no SDK code.

## How it connects

The SDK reads the Metro bundle URL (`SourceCode.scriptURL`) and connects to that same host on port `9393`. Simulators (`localhost`), Android emulators (`10.0.2.2`), Wi-Fi devices (LAN IP), and USB Android devices (`localhost` via `adb reverse`, managed by the server) work without manual IP setup. Pass `host` and `port` to `connect()` to override.

## API

### `connect(options)`

Call once in dev builds. Calling `connect()` again while already connected returns the existing connection.

| Option | Default | Description |
| --- | --- | --- |
| `host` | Metro bundle host, else `'localhost'` | Dev machine address |
| `port` | `9393` | Debug server port; must match `npx rn-debug-kit --port` |
| `appName` | `'React Native app'` | Label shown in the web UI |
| `ignoreUrls` | `[]` | Strings (substring match) or `RegExp` patterns of URLs not to capture. Metro and the debug server are always ignored. |
| `network` | `true` | Capture `XMLHttpRequest` and `fetch` traffic |
| `console` | `true` | Capture `console.*` output and uncaught JS errors |
| `inlineBodyLimit` | `262144` (256 KB) | Character limit for inline bodies; longer bodies are truncated and loaded on demand |
| `mocks` | `true` | Divert matching requests to configured mocks |
| `mockStartupWaitMs` | `1000` | Maximum milliseconds start-up requests wait once for initial mock rules (`0` disables) |

Returns `{ url, connected, disconnect() }`. Calling `disconnect()` stops capturing, restores patched globals, and closes the WebSocket.

### `log(source, level, ...args)`

Sends a log entry (`'debug' | 'log' | 'info' | 'warn' | 'error'`) with a custom source label to the web UI without printing to the device console. Does nothing until `connect()` has been called.

## Limitations

- Verified on an Android device with the bare React Native example. The Expo example builds and launches on Android but has not been checked end to end yet. iOS and Expo Go have not been tested.
- Unhandled promise rejections and WebSocket traffic are not captured.
- Binary bodies are recorded by content type and size only, and cannot be mocked.
- Mocks match HTTP method, path, and query only, not headers or request bodies.

Full documentation is in the [project README](https://github.com/zhuliminl/rn-debug-kit#readme).
