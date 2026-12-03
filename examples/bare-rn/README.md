# Bare React Native example

A React Native 0.88 app created with `@react-native-community/cli` with `rn-debug-kit` integrated. The only app-code setup is in [index.js](index.js):

```js
if (__DEV__) {
  require('@rn-debug-kit/client').connect({ appName: 'Bare RN example' });
}
```

When `connect()` is inside `if (__DEV__)`, release bundles contain no SDK code.

This example links `@rn-debug-kit/client` directly from the repository (`file:../../packages/client`), so [metro.config.js](metro.config.js) watches the repository root. Apps installing `@rn-debug-kit/client` from npm do not need that Metro configuration.

## Run

Requires Node 22.11+ (React Native 0.88). First build the monorepo from the repository root (`pnpm install && pnpm build`), then in this directory:

```bash
npm install
npm run debugger   # starts the debug server on port 9393 and opens http://localhost:9393
npm start          # starts Metro on port 8088 (in a second terminal)
npm run android    # or: npm run ios (after bundle install && cd ios && bundle exec pod install)
```

> **Note:** Verified on an Android 12 device (network capture, console and mocks, with Metro on 8088). iOS has not been tested yet.

Tap the buttons in the app (`GET with fetch`, `POST JSON with fetch`, `GET with XMLHttpRequest`, `Large response`, `404 response`, `Unreachable host`, and the `console.*` buttons) to see requests and logs in the web UI.

## Trying mocks

This example includes [.rn-debug/mocks.json](.rn-debug/mocks.json) with two endpoints (`GET /todos/1` and `GET /users/*`) and three scenarios (**Happy path**, **Errors**, **Slow network**).

Open **Mocks** in the web UI, apply a scenario (or pick a response per endpoint in list mode), and tap **GET with fetch** or **GET with XMLHttpRequest** again. Responses change immediately without reloading the app. Use the master switch to turn all mocking off without losing configuration.

## Ports

- **Metro runs on port `8088`** instead of `8081` so `8081` stays free for other projects. The port is configured in `package.json` scripts and in `android/gradle.properties` (`reactNativeDevServerPort=8088`); `npm run ios` passes `--port 8088`.
- **The debug server runs on port `9393`** by default. No extra SDK configuration is needed for Metro on `8088` because the SDK reads only the host from the bundle URL.
- On a USB Android device, the debug server runs `adb reverse tcp:9393 tcp:9393` automatically, and `npm run android` sets up `adb reverse` for Metro on `8088`.
