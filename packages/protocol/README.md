# @rn-debug-kit/protocol

Internal package for [rn-debug-kit](https://www.npmjs.com/package/rn-debug-kit).

Contains:
- The versioned WebSocket wire protocol shared by `@rn-debug-kit/client` and `rn-debug-kit`.
- The UI message types shared by the server and web UI.
- The mock workspace model (endpoints, responses, scenarios, list mode, master switch), validation, rule compilation, and request matching.

You do not need to install this package directly; `@rn-debug-kit/client` and `rn-debug-kit` depend on it. See the [project README](https://github.com/zhuliminl/rn-debug-kit#readme) for usage instructions.
