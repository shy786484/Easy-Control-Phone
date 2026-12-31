# 第三方组件

本仓库的 MIT 许可只覆盖插件自身代码（`lib/`、`scripts/`）。以下第三方组件各自遵循其原始许可。

## scrcpy-server.jar

- 来源：[Genymobile/scrcpy](https://github.com/Genymobile/scrcpy) 的 release 产物 `scrcpy-server-<version>`
- 许可：Apache License 2.0
- 用途：在设备上执行，负责屏幕采集、H.264 编码与控制事件注入
- 本仓库随 `tools/scrcpy-server.jar` 分发该二进制文件，未做任何修改
- 许可全文：<https://www.apache.org/licenses/LICENSE-2.0>

未包含该二进制也可使用：把 `serverJar` 配置项指向任意同版本的 `scrcpy-server` 文件，或把 `tools/scrcpy-server.jar`
替换为你自己下载的版本。注意服务端版本必须与 `lib/session.js` 中的 `SCRCPY_VERSION` 一致，否则服务端会拒绝启动。

## Android SDK Platform-Tools（`adb`）

- 来源：Google 官方 platform-tools 最新发布包（`https://dl.google.com/android/repository/platform-tools-latest-windows.zip`、`-darwin.zip`、`-linux.zip`），仅提取运行所需的 `adb` 及 Windows DLL，未做修改
- 随包分发位置：`tools/platform-tools/windows/`（`adb.exe`、`AdbWinApi.dll`、`AdbWinUsbApi.dll`）、`tools/platform-tools/macos/adb`（x64 + arm64 通用二进制）、`tools/platform-tools/linux/adb`（x86_64）；官方 NOTICE 位于 `tools/platform-tools/NOTICE.txt`
- 许可：Android SDK License / Apache License 2.0（详见随包 `NOTICE.txt`）
- 脚本 `scripts/fetch-tools.mjs` 不再下载 platform-tools，仅校验内置文件并按需拉取 scrcpy-server
- 内置二进制 SHA-256：
  - `windows/adb.exe`: `BAE5CE98846B19CAA74A34900850CAA8B21D01976932B2AD83BAEB5DE5651AEE`
  - `windows/AdbWinApi.dll`: `ED20ABFB8B423029A2278D3947C1A1235774AFD1B0E0E08405591E6F1D237A49`
  - `windows/AdbWinUsbApi.dll`: `AC658211AC7991CE581F4F2EFFF86358ABDCA8EB1BC0F38D7686CBF4215F7C1F`
  - `macos/adb`: `A1C4253C2F7336DD3E600689AEF1C451CA0C74A614EA8495A79058FCD7299DE3`
  - `linux/adb`: `7C8042370CB04AD0F6EAD179174D8CC52F119FFBCAFDEFE6DB9A4DB49B731F95`
  - `NOTICE.txt`: `4BB69D666C27E0D020613E9ADD9DBE3881AA826B6C4E3641821835616BF76FFB`
- 平台/架构限制：仅随包提供上述三个平台；不支持的平台/架构不会回退到外部 adb，会在状态与错误提示中明确说明。当前在 Windows x64 实测；macOS/Linux 二进制已核验官方来源、架构与文件内容，但未在对应系统运行验证

## 控制协议

`lib/protocol.js` 的字节布局与 `lib/session.js` 的 socket 协议实现参考 scrcpy 的公开协议文档与源码，
属于对协议规范的独立实现，未复制其 C 源码。

## iOS 桥接子进程（`bridge/`）

- 依赖：[pymobiledevice3](https://github.com/doronz88/pymobiledevice3)（GPL-3.0-or-later）与 [PyAV](https://github.com/PyAV-Org/PyAV)（BSD-3-Clause）
- 许可：`bridge/ios_bridge.py` 作为独立子进程运行，遵循 GPL-3.0-or-later；Apple Developer Disk Image 不随仓库分发，由设备侧服务在首次连接时挂载。

## iOS 运行时（npm 平台包与 Release 压缩包）

- 内容：Python 3.11 嵌入式发行版（PSF-2.0）、`pymobiledevice3`（GPL-3.0-or-later）、PyAV（BSD-3-Clause），以及 PyAV wheel 附带的 FFmpeg 动态库（LGPL-2.1-or-later，未修改）
- 该运行时不进 git 仓库，用 `npm run build:ios-runtime` 生成后作为独立 npm 包与 Release 资源分发，在其自身目录内附许可说明
- 下架或替换运行时不影响插件主体：配置 `EASY_CONTROL_PHONE_IOS_PYTHON` 指向自备环境即可
