# Changelog

## 0.1.0 (unreleased)

Initial release preparation (not yet published to npm).

- **Network capture:** Captures `fetch`, `XMLHttpRequest`, and axios traffic by patching `XMLHttpRequest.prototype`, including React Native's blob-based `fetch` responses and `FormData` field summaries. Bodies larger than 256 KB are truncated inline and loaded in full on demand. Supports Copy cURL, Copy URL, and HAR 1.2 export (redacts auth headers by default; URLs and bodies are not redacted).
- **Console capture:** Captures `console.debug`, `console.log`, `console.info`, `console.warn`, `console.error`, and uncaught JS errors via `ErrorUtils`, with safe value serialization, level filters, and text search. Includes `log(source, level, ...args)` for custom log sources.
- **Mocks:** Supports endpoints matched by method, path (`exact`, `glob`, `regex`), and query (`ignore`, `contains`, `exact`), with multiple responses per endpoint (status, delay, headers, body). Supports list mode, named scenarios, a master switch, and creating mocks from captured requests via "Mock this response". Stored in `.rn-debug/mocks.json` in the project directory (read at server start).
- **Web UI:** Split Network and Console view with resizable stacked or side-by-side layout, multi-app session filtering, and highlighting of logs written while a selected request was in flight.
- **Connection:** Automatic dev-machine host discovery from the Metro bundle URL, automatic reconnect with offline queuing, and automatic `adb reverse` maintenance for USB Android devices.
- **SDK:** Pure JavaScript for React Native 0.68+ and Expo, omitted from release bundles when called inside `if (__DEV__)`. Verified on an Android device with the bare React Native example. The Expo example builds and launches on Android but has not been checked end to end yet. iOS and Expo Go have not been tested.
