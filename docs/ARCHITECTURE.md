# Architecture

## Scope

Three features: **network capture**, **console logs**, and **API mocks**.

Anything beyond these three features is out of scope for now.

## Goals

1. One-line setup with no native dependencies (bare React Native and Expo).
2. Never modify files in the user's `node_modules`. Integrate only through public entry points.
3. Dev builds only, guarded by `__DEV__`, so release bundles contain no SDK code.
4. Zero-config connection: determine the dev machine's address from the Metro bundle URL.
5. Single command to start: `npx rn-debug-kit`, on Node 18+, with no other runtimes.
6. Coexist with React Native DevTools, Reactotron, and similar tools.

## Overview

```mermaid
flowchart LR
    subgraph App["RN app (__DEV__)"]
        SDK["@rn-debug-kit/client<br/>network / console / mock"]
    end
    subgraph Dev["Dev machine"]
        Server["rn-debug-kit server<br/>HTTP + WS · ring buffers · mock store"]
        Web["Web UI"]
        Files[".rn-debug/mocks.json<br/>(in the app project, committable)"]
    end
    SDK <-->|"WebSocket, versioned protocol"| Server
    SDK -->|"mocked requests"| Server
    Server <-->|"WebSocket"| Web
    Server <--> Files
```

## Design

### Setup

- **One line** in the entry file (`index.js` or `index.ts`): `if (__DEV__) require('@rn-debug-kit/client').connect(options)`.
- **No Metro plugin.** Metro only runs "run before main" modules that are already in the dependency graph, so injecting the SDK from `metro.config.js` would mean rewriting the entry file through a custom Babel transformer, chained with React Native's and Expo's. That is fragile for little gain over one line of code.

### Connection

1. Host comes from `SourceCode.scriptURL` (checked via `TurboModuleRegistry.get('SourceCode')` first, then `NativeModules.SourceCode`), falling back to `'localhost'`. That host is already reachable from the device, whether it is a simulator (`localhost`), Android emulator (`10.0.2.2`), a LAN IP, or `localhost` behind `adb reverse`. It can be overridden with `connect({ host, port })`.
2. Default port is `9393`. If the port is taken, the server exits with an error instead of killing the other process.
3. Handshake: `hello` -> `hello.ack`. Protocol version mismatches are rejected with a message naming the versions involved.
4. Reconnects with exponential backoff (`500` ms to `10000` ms). While offline, outgoing frames are buffered in a bounded queue (1000 messages, oldest dropped) and flushed on reconnect. The SDK sends a per-runtime `instanceId` so reconnects continue the same session.
5. On start, the CLI keeps `adb reverse tcp:<port> tcp:<port>` in place for connected Android devices (opt out with `--no-adb-reverse`). This covers USB devices whose bundle URL is `localhost`.

### Network capture

- Patches `XMLHttpRequest.prototype` directly (`open`, `setRequestHeader`, `send`, `abort`) instead of claiming React Native's single `XHRInterceptor` slot. React Native's `fetch` (which uses `blob` responses, read back as text via `FileReader` for textual content types) and axios run on top of XHR.
- Ignores traffic to the Metro origin and the debug server origin by default. Additional exclusions can be passed via `ignoreUrls`.
- Bodies up to `inlineBodyLimit` (default `262144` characters / 256 KB) are sent inline. Longer bodies are sent truncated; the SDK keeps up to 50 full bodies in an in-memory `BodyStore` and serves them on demand when the UI requests `network.getBody`.
- Binary bodies are recorded by content type and size only (`kind: 'omitted'`). `FormData` request bodies are summarized as JSON field names and file descriptions (`summary: 'form-data'`).
- WebSocket traffic is not captured.
- Exports: copy as cURL and export as HAR 1.2. HAR export redacts auth headers (`Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `X-Auth-Token`, `X-CSRF-Token`) by default; URLs and bodies are not redacted.

### Console

- Patches `console.debug`, `console.log`, `console.info`, `console.warn`, and `console.error`. The original method always runs first, so Metro output and LogBox behave unchanged.
- Safe serialization (`serialize`) handles circular references, `Error` instances with stacks, `Date`, `BigInt`, `Symbol`, `NaN`/`Infinity`, functions, throwing getters, and depth/entry/string/node limits (`maxDepth: 6`, `maxEntries: 100`, `maxString: 10000`, `maxNodes: 5000`).
- Each captured entry is sent immediately as a `console.entry` frame (or queued up to 1000 frames while offline).
- Captures uncaught JS errors through `ErrorUtils`, chaining the previous global handler. Unhandled promise rejections are not captured yet because React Native's hooks for them differ by engine and version.
- `log(source, level, ...args)` exported from `@rn-debug-kit/client` sends entries under a custom source label without printing to the device console.

### Mocks

- **Model:** An **endpoint** defines method, path, and query matching and holds one or more **responses** (status `200`–`599`, delay `0`–`60000` ms, headers, body). A **scenario** is a named set of endpoint-to-response bindings applied together. **List mode** (per-endpoint selection) and running a **scenario** are mutually exclusive. A **master switch** (`enabled`) turns all mocking off without losing configuration.
- **Storage:** Saved as pretty-printed JSON at `.rn-debug/mocks.json` in the current working directory (configurable via `--mocks`), intended to be committed. The file is read when the server starts; manual edits on disk require a server restart.
- **Shared logic:** The model, validation, rule compilation, and matching live in `@rn-debug-kit/protocol` (`mock.ts`), shared by server, UI, and SDK. Validation rejects values Node cannot send (invalid header names/values, statuses outside `200`–`599`) and stateful regex flags (`g`, `y`). A file that cannot be read or fails validation is never overwritten; mocks stay read-only until fixed.
- **Saving:** The server is the only writer and writes atomically via a temporary file rename. Each save carries a `saveId` and `baseVersion`; stale saves are rejected as conflicts, and only the saving tab receives `mocksSaved` or `mocksError` (with the current state to adopt on conflict). The UI autosaves drafts, retains offline edits, and rebases after reconnect if the server content is unchanged.
- **Matching:** Matches HTTP method, path (`exact`, `glob`, or `regex`), and query (`ignore`, `contains`, or `exact`). Request headers and bodies are not matched. Compiled rules are sorted by specificity (`exact` > `glob` with fewer wildcards > `regex`, then `exact` query > `contains` > `ignore`, then concrete method over `*`).
- **Execution:** The server pushes compiled rules (`mock.rules`) on connect and after every save. In the app, the target URL is chosen when `open()` is called because React Native's XHR rejects a second `open()`. Matching requests are opened against `/__mock/<endpointId>` on the server with their original method, headers, and body. The server looks up the effective response at request time, so edits apply to the next request. Captured entries keep the original URL and record `mockRuleId`.
- **Start-up hold:** Until the first rule set arrives (or `mockStartupWaitMs` expires, default `1000` ms, once per start-up), `open`, `setRequestHeader`, and `send` are recorded and replayed together once rules arrive so initial app requests can be mocked.
- **Mock from capture:** "Mock this response" creates an endpoint (or adds a response to an existing endpoint with the same method and exact path) from a captured response. In list mode it activates the new response; while a scenario is running it only adds the response. Binary responses cannot be mocked.

### Server

- Node 18+, HTTP and WebSocket (`ws`).
- Captured requests, logs, and sessions are stored in in-memory bounded buffers (defaults: 2000 requests, 5000 log entries, 50 sessions). Only `mocks.json` is persisted.
- One HTTP server listens on `--host` (default `0.0.0.0`) and `--port` (default `9393`). Static UI files and the `/ui` WebSocket accept loopback (`localhost`) connections only, and `/ui` rejects non-localhost `Origin` headers from browsers. The `/app` WebSocket and `/__mock/` HTTP routes accept connections from devices on the network.

## Compatibility targets and verification status

| Area | Target | Verification status |
| --- | --- | --- |
| React Native | 0.68+ (Hermes and JSC; old and new architecture) | Verified on an Android device with RN 0.88 (new architecture, Hermes); older versions not yet tested |
| Expo | SDK 50+, development builds and Expo Go | Android development build (SDK 58) compiles and launches; capture not yet checked end to end; Expo Go not yet tested |
| Platforms | Android and iOS, simulators/emulators and devices | Android verified; iOS not yet tested |
| Node | 18, 20, 22 | In the CI matrix (CI has not run yet; tested locally on Node 18) |

## Roadmap

| Milestone | Status | Scope |
| --- | --- | --- |
| M0 | Done | Monorepo, protocol package, CI |
| M1 | Done | SDK network and console capture, host discovery, server, web UI, bare RN example |
| M2 | Done | Mocks: model, project-local storage, redirect execution, mock-from-capture |
| M3 | In progress | Expo example, HAR export, documentation, publish 0.1.0 to npm |
| Later | Planned | In-app offline mock serving, WebSocket frame capture |
