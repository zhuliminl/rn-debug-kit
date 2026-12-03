# Contributing

Issues and pull requests are welcome.

## Setup

Requires Node 18+ and pnpm 9 (`corepack enable`). The example apps require Node 22.11+ and run Metro on port `8088` so port `8081` stays free.

```bash
pnpm install
pnpm build
pnpm test
```

## Repository layout

- `packages/protocol`: Versioned wire protocol and mock workspace model shared by all packages.
- `packages/client`: In-app SDK. Keep it pure JavaScript with no native code and no runtime dependencies other than `@rn-debug-kit/protocol`.
- `packages/server`: CLI, HTTP/WebSocket server, `adb reverse` helper, and mock file storage.
- `packages/web`: React web UI, built and copied into `packages/server/dist/web`.
- `examples/bare-rn` and `examples/expo-app`: Example apps linked to the local SDK for manual testing.

## Developing the web UI

Start the debug server and Vite dev server in separate terminals:

```bash
node packages/server/dist/cli.js --no-open
pnpm --filter @rn-debug-kit/web dev
```

Vite proxies `/ui` to `ws://localhost:9393`. To test against a real or emulated device, run one of the apps in [examples/bare-rn](examples/bare-rn) or [examples/expo-app](examples/expo-app).

## Before opening a pull request

Run the full check suite locally:

```bash
pnpm run ci
```

This runs:
- `pnpm build` — builds all packages and copies the web UI into `packages/server/dist/web`
- `pnpm test` — runs the Vitest suite
- `pnpm check:pack` — packs publishable packages and verifies tarball contents and resolved dependencies

Guidelines:
- Add or update tests for behavior changes. The fake XHR in `packages/client/test/fakes.ts` is intentionally as strict as React Native's (for example, rejecting a second `open()` call); keep it that way.
- Changes to wire message shapes in `packages/protocol` must remain backwards-compatible with `PROTOCOL_VERSION`, or bump `PROTOCOL_VERSION`.
- Update [CHANGELOG.md](CHANGELOG.md) for user-facing changes.
