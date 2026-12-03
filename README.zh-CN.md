# rn-debug-kit

[English](README.md) | 简体中文

面向 React Native 的浏览器端调试工具：抓包、查看 console 日志，以及按场景切换 API Mock。

- **一行代码接入。** 纯 JavaScript 实现，不含原生代码，不需要 `pod install`，也不需要重新编译原生工程。支持 React Native 0.68+ 和 Expo。
- **仅在开发环境生效。** 将 `connect()` 写在 `if (__DEV__)` 中时，release 包不包含任何 SDK 代码。
- **自动发现本机地址。** SDK 从 Metro bundle 地址解析开发机 host，模拟器、Wi-Fi 真机和 USB 连接的 Android 设备都无需手动配 IP。
- **团队共享的场景 Mock。** 把多个接口的返回组合成场景，一键切换。Mock 配置以 JSON 文件保存在项目仓库中。
- **与其他调试工具共存。** 直接给 `XMLHttpRequest.prototype` 打补丁，不占用 React Native 唯一的 `XHRInterceptor` 槽位。

> **当前状态：** 0.1.0 版本已准备就绪，但尚未发布到 npm。目前可以通过仓库中的 [bare React Native 示例](examples/bare-rn) 或 [Expo 示例](examples/expo-app) 试用。

## 快速上手

**1. 安装**（安装为 devDependencies 即可，不会打进 release 包）：

```bash
npm install --save-dev @rn-debug-kit/client rn-debug-kit
```

**2. 在入口文件添加一行代码**（`index.js`，Expo 项目为 `index.ts`），放在注册应用之前：

```js
if (__DEV__) {
  require('@rn-debug-kit/client').connect()
}
```

**3. 在项目根目录启动调试服务**。默认监听 `9393` 端口，并自动在浏览器打开 `http://localhost:9393`：

```bash
npx rn-debug-kit
```

**4. 重新加载 App。** 应用发出的 `fetch`、`XMLHttpRequest` 和 axios 请求，以及 console 输出和未捕获异常都会显示在浏览器中。

## Web 界面

Web 界面默认以分屏方式同时展示 Network（网络）和 Console（控制台）。你可以拖动分隔条调整比例，在上下布局和左右布局之间切换，或只查看单个面板。

- **Network：** 查看状态码、请求方法、URL、耗时、大小、请求头/响应头、请求体和响应体。JSON 内容自动格式化。超过 `inlineBodyLimit`（默认 256 KB）的内容会在列表中截断传输，可在详情中按需加载完整内容。支持复制为 cURL 或复制 URL。
- **Console：** 展示 `console.debug`、`console.log`、`console.info`、`console.warn`、`console.error` 以及未捕获的 JS 异常。支持按日志级别筛选和关键词搜索。在 Network 中选中某条请求时，Console 会高亮该请求进行期间同一个应用输出的日志。
- **多应用支持：** 可按连接会话筛选单个应用，或合并查看所有应用的数据。

## Mock

在 Web 界面中打开 **Mocks** 面板，或在 Network 面板中选中一条已捕获的请求并点击 **Mock this response**。

- **接口（Endpoint）：** 定义需要拦截的请求条件，包括 HTTP 方法（或 `*` 表示任意方法）、路径（精确匹配、通配模式如 `/users/*` 或 `/api/**`，或正则表达式）以及查询参数（`ignore`、`contains` 或 `exact`）。每个接口可配置一个或多个**响应（Response）**。
- **响应（Response）：** 定义状态码（`200`–`599`）、可选延迟（`0`–`60000` 毫秒）、响应头和响应体。
- **列表模式（List mode）：** 每个接口使用各自选中的那一份响应（未选中则不拦截）。
- **场景（Scenario）：** 一组命名的「接口 → 响应」组合（例如 "Happy path"、"Errors"、"Slow network"）。应用某个场景会同时切换其中所有接口的响应。场景运行期间，只有该场景中启用的接口会被 Mock，其余请求照常发往真实服务器。
- **总开关（Master switch）：** 关闭所有 Mock，同时保留已配置的接口、列表模式选择和场景，不会丢失配置。

所有修改对下一个请求立即生效，无需重新加载 App。被 Mock 的请求在 Network 中仍显示原始 URL，并带有 **Mock** 标记。

### 存储方式

Mock 配置会以格式化 JSON 保存在启动服务所在目录下的 `.rn-debug/mocks.json`（可通过 `--mocks <file>` 指定其他路径）。文件在首次保存时创建，适合提交到代码仓库供团队共享。示例文件见 [examples/bare-rn/.rn-debug/mocks.json](examples/bare-rn/.rn-debug/mocks.json)。

### 工作原理

服务端在应用建立连接时以及每次保存后，将编译好的规则推送给应用。请求命中规则时，SDK 会将其转发到 `http://<host>:<port>/__mock/<endpointId>`，并保留原始方法、请求头和请求体。应用刚启动时，请求会最多等待 `mockStartupWaitMs`（默认 `1000` 毫秒，仅触发一次）以等待首批规则下发，从而支持 Mock 启动阶段发出的请求。

## 导出 HAR

点击 Network 工具栏中的 **Export HAR**，可将当前列表中的请求（筛选后的结果）导出为 HAR 1.2 文件，可用 Chrome DevTools、Charles 或 Proxyman 打开。

- **Redact auth headers** 默认开启，会将 `Authorization`、`Proxy-Authorization`、`Cookie`、`Set-Cookie`、`X-API-Key`、`X-Auth-Token` 和 `X-CSRF-Token` 的值替换为 `[redacted]`。
- 脱敏仅覆盖上述认证请求头，**不会**处理 URL（例如 `?access_token=...`）以及请求体/响应体。分享文件前请自行检查。
- 已按需加载的完整响应体会包含在导出文件中；未加载的截断内容会按捕获时的状态导出并附带注释。体积以字节为单位；由于未捕获 HTTP 协议版本，该字段留空。

## 连接与端口

### App 如何找到调试服务

SDK 读取 Metro bundle 的 URL（`SourceCode.scriptURL`），并连接到同一主机的 `9393` 端口：

| 运行环境 | Bundle 主机地址 | 可连通原因 |
| --- | --- | --- |
| iOS 模拟器 | `localhost` | 模拟器与 Mac 共享网络 |
| Android 模拟器 | `10.0.2.2` | 模拟器将 `10.0.2.2` 映射到宿主机 |
| Wi-Fi 真机 | 开发机局域网 IP | 服务端默认监听 `0.0.0.0` |
| USB 连接的 Android 真机 | `localhost` | 服务端自动维护 `adb reverse tcp:<port> tcp:<port>` |

如果实际网络环境不同，可以通过 `connect({ host, port })` 手动指定地址和端口。

### 自定义端口

- **Metro 使用其他端口**（例如 `react-native start --port 8088`）：无需额外配置。SDK 只取 bundle URL 中的 host，并自动忽略该 Metro 源自身的流量。
- **调试服务使用其他端口：** 启动时指定 `npx rn-debug-kit --port 9494`，并在应用中传入相同端口 `connect({ port: 9494 })`。服务端会自动为该端口维护 `adb reverse`。
- **连接诊断提示：** 如果连续 3 次连接服务端失败，SDK 会通过 `console.log` 在 Metro 终端打印一次提示信息（不会触发 App 内的 LogBox 警告），列出尝试连接的地址。

## 客户端 API

### `connect(options)`

在开发构建中调用一次即可。已连接状态下重复调用会返回现有连接实例。

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `host` | Metro bundle 的 host，回退为 `'localhost'` | 开发机地址 |
| `port` | `9393` | 调试服务端口，需与 `--port` 一致 |
| `appName` | `'React Native app'` | 在 Web 界面中显示的应用名称 |
| `ignoreUrls` | `[]` | 不捕获的 URL 规则列表，支持子串匹配或 `RegExp`。Metro 和调试服务自身流量始终被忽略。 |
| `network` | `true` | 是否捕获 `XMLHttpRequest` 和 `fetch` 请求 |
| `console` | `true` | 是否捕获 `console.*` 输出和未捕获的 JS 异常 |
| `inlineBodyLimit` | `262144`（256 KB） | 内联传输的字符数上限；超出部分截断传输，需要时按需拉取完整内容 |
| `mocks` | `true` | 是否将命中的请求路由到已配置的 Mock |
| `mockStartupWaitMs` | `1000` | 应用刚启动时，请求等待首批 Mock 规则下发的最长时间（毫秒，仅一次；`0` 表示不等待） |

`connect()` 返回一个 `Connection` 对象，包含 `{ url, connected, disconnect() }`。调用 `disconnect()` 会停止捕获、恢复被打补丁的全局对象并关闭 WebSocket。

### `log(source, level, ...args)`

```js
require('@rn-debug-kit/client').log('auth', 'info', 'Session refreshed')
```

向 Web 界面发送一条带有自定义来源标签的日志，不会打印到设备控制台。在调用 `connect()` 之前不会生效。

## 服务端 CLI

```bash
npx rn-debug-kit [options]
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-p, --port <port>` | `9393` | Web 界面和应用连接使用的端口 |
| `--host <address>` | `0.0.0.0` | 监听的网络接口地址 |
| `--mocks <file>` | `.rn-debug/mocks.json` | Mock 工作区文件路径（相对于当前目录） |
| `--no-open` | — | 启动时不自动打开浏览器 |
| `--no-adb-reverse` | — | 不为已连接的 Android 设备执行 `adb reverse` |
| `-v, --version` | — | 打印服务端版本 |
| `-h, --help` | — | 显示帮助信息 |

Web 界面和 `/ui` WebSocket 仅限本机回环地址（`localhost`）访问；只有 `/app` 通道和 `/__mock/` 路由接受来自局域网设备的连接。捕获的请求和日志仅保存在内存中（默认最多保留 2000 条请求和 5000 条日志），服务停止后即清空。

## 已知限制与验证状态

- **验证状态：** 已在一台 Android 12 真机上用 bare React Native 示例验证（抓包、日志和 Mock）。Expo 示例在同一台设备上能编译并启动，但还没有完整验证抓包。iOS 和 Expo Go 尚未测试。
- **未处理的 Promise rejection：** 暂未捕获（已支持捕获未处理的 JS 异常）。
- **WebSocket 流量：** 暂未捕获。
- **二进制内容：** 图片、protobuf 等二进制载荷仅记录类型和大小，暂不支持 Mock。
- **Mock 匹配范围：** 仅匹配 HTTP 方法、路径和查询参数，不匹配请求头和请求体。
- **HAR 脱敏范围：** 仅脱敏认证请求头，不处理 URL 或请求/响应体。
- **手动编辑 `mocks.json`：** 服务端仅在启动时读取 `mocks.json`。服务运行期间请在 Web 界面中修改，或在手动编辑文件后重启服务。

## 包结构

| 包名 | 说明 |
| --- | --- |
| [`@rn-debug-kit/protocol`](packages/protocol) | 各端共用的版本化通信协议与 Mock 工作区模型 |
| [`@rn-debug-kit/client`](packages/client) | 应用内 SDK |
| [`rn-debug-kit`](packages/server) | CLI 调试服务与内置 Web 界面 |
| [`@rn-debug-kit/web`](packages/web) | Web 界面源码（私有包，构建时打包进 `rn-debug-kit`） |

## 本地开发

需要 Node 18+ 和 pnpm 9（`corepack enable`）。示例应用需要 Node 22.11+，并且将 Metro 运行在 `8088` 端口，以免占用默认的 `8081` 端口。

```bash
pnpm install
pnpm build
pnpm test
```

开发 Web 界面时，先启动服务端（`node packages/server/dist/cli.js --no-open`），再运行 `pnpm --filter @rn-debug-kit/web dev`。Vite 会将 `/ui` 代理到 `ws://localhost:9393`。

设计细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，贡献指南见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE)
