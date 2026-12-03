# Expo example

An Expo SDK 58 app (blank TypeScript template) with `rn-debug-kit` integrated. The only app-code setup is in [index.ts](index.ts):

```ts
if (__DEV__) {
  require('@rn-debug-kit/client').connect({ appName: 'Expo example' });
}
```

When `connect()` is inside `if (__DEV__)`, release bundles contain no SDK code. `rn-debug-kit` is pure JavaScript and adds nothing to the native build.

This example links `@rn-debug-kit/client` directly from the repository (`file:../../packages/client`), so [metro.config.js](metro.config.js) watches the repository root. Apps installing `@rn-debug-kit/client` from npm do not need that Metro configuration.

## Run

Requires Node 22.11+. First build the monorepo from the repository root (`pnpm install && pnpm build`), then in this directory:

```bash
npm install
npm run debugger   # starts the debug server on port 9393 and opens http://localhost:9393
npm run android    # builds an Android development build and starts Metro on port 8088
```

> **Note:** The Android development build compiles, bundles with the SDK included once, and launches on a device, but capture in it has not been checked end to end yet. iOS and Expo Go have not been tested.

Tap the buttons in the app to send requests and console logs to the web UI.

## Trying mocks

This example includes [.rn-debug/mocks.json](.rn-debug/mocks.json) with the same endpoints (`GET /todos/1` and `GET /users/*`) and scenarios (**Happy path**, **Errors**, **Slow network**) as the bare React Native example.

Open **Mocks** in the web UI, apply a scenario (or pick responses per endpoint in list mode), and tap **GET with fetch** or **GET with XMLHttpRequest** again. Use the master switch to disable all mocking without losing configuration.

## Ports

- **Metro runs on port `8088`** (configured in `package.json` scripts) so `8081` stays free for other projects.
- **The debug server runs on port `9393`** by default. No extra SDK configuration is needed for Metro on `8088` because the SDK reads only the host from the bundle URL.
