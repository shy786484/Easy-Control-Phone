# 手机操作 skill（easy-control-phone）

`easy-control-phone` 通过 DSH skill provider 注册 `easy-control-phone`。模型在用户提出“操作手机”类请求时自动加载该 skill，并调用其自带 CLI 脚本操作已连接的 Android 手机或 iPhone。

## 目录与打包

- `skills/easy-control-phone/SKILL.md`：skill 名称、适用场景、触发条件、能力与参数说明、调用示例、禁止/不适用场景。
- `skills/easy-control-phone/scripts/easy-control-phone.mjs`：skill 自带 CLI 入口，调用 `lib/phone/cli.js`。
- `lib/skill-provider.js`：通过 `ctx.skills.registerProvider` 把 `skills/` 下的 skill 注册到 DSH skill 目录。
- `lib/phone/actions.js`、`lib/phone/runtime.js`、`lib/phone/cli.js`：手机动作层、独立运行时与 CLI。
- `package.json` 的 `files` 包含 `skills`，`bin` 提供 `easy-control-phone`。

## 调用方式

模型加载 skill 后执行：

```text
node <资源目录>/scripts/easy-control-phone.mjs <action> [--key value ...]
node <资源目录>/scripts/easy-control-phone.mjs <action> --json '{"key":"value"}'
```

输出单行 JSON：成功 `{ok:true,action,device?,data,warnings?}`；失败 `{ok:false,action,error:{code,message,details?,retryable}}`。

## 18 个动作

| 动作 | 参数 | 说明 |
|---|---|---|
| `list-devices` | 无 | 只读列出设备、默认设备、会话与 provider 状态。 |
| `select-device` | `--device` 必填 | 选择默认设备与输入焦点。 |
| `get-device-state` | `--device` 可选 | 读取屏幕尺寸/旋转、显示、亮灭、锁屏、前台应用。 |
| `tap` | `--x` `--y` 必填 | 单击。 |
| `long-press` | `--x` `--y` 必填；`--duration-ms` 500..10000 默认 800 | 长按。 |
| `swipe` | `--from-x` `--from-y` `--to-x` `--to-y` 必填；`--duration-ms` 50..10000 默认 300 | 滑动。 |
| `screenshot` | `--output-path` 可选 | Android 截屏保存 PNG。 |
| `press-key` | `--key` 必填 | 发送系统按键。 |
| `screen-on` | 无 | Android 点亮屏幕并验证。 |
| `screen-off` | 无 | Android 熄灭屏幕并验证。 |
| `unlock` | 无 | Android 解除无凭据锁屏；安全锁屏返回 `UNLOCK_REQUIRES_USER`。 |
| `record-screen` | `--duration-sec` 1..180 默认 5；`--bit-rate` 1000000..20000000 默认 4000000；`--output-path` 可选 | Android 录屏并拉回 MP4。 |
| `install-app` | `--apk-path` 必填 | Android 安装允许根内 `.apk`。 |
| `uninstall-app` | `--package-name` 必填 | Android 卸载指定包名。 |
| `notification-panel` | `--panel` 默认 `notifications`；`--action` 默认 `open` | 打开/收起通知或快捷设置面板。 |
| `input-text` | `--text` 必填 | 输入文本；Android 优先 scrcpy 剪贴板粘贴。 |
| `push-file` | `--local-path` `--remote-path` 必填 | Android 推送文件到设备。 |
| `pull-file` | `--remote-path` 必填；`--output-path` 可选 | Android 从设备拉取文件。 |

所有动作支持可选 `--device <deviceId|serial>`；显式指定不改变默认焦点。

## 环境与安全边界

- 默认托管输出目录：`$DSH_HOME/tmp/easy-control-phone`（未设置 `DSH_HOME` 时为 `~/.dsh/tmp/easy-control-phone`）。
- `EASY_CONTROL_PHONE_OUTPUT_DIR` 指定输出目录；`EASY_CONTROL_PHONE_ALLOWED_PATHS` 追加允许根（系统路径分隔符分隔）。adb 始终使用插件随包内置副本（支持 Windows x64 / macOS x64·arm64 / Linux x64），不读取 `ADB_PATH`、`adbPath` 或系统 `PATH`；不支持的平台/架构会返回明确的不可用提示。
- 本地输入/输出路径必须位于允许根内，拒绝越界符号链接；APK ≤1 GiB、上传文件 ≤2 GiB；APK 必须 `.apk`、截图显式路径 `.png`、录屏 `.mp4`。
- `unlock` 不绕过安全锁屏；卸载应用、熄屏、覆盖文件等破坏性操作需先确认。
- iOS 仅复用现有 sidecar 可做项；截屏、录屏、安装/卸载、文件传输、亮熄屏、解锁等返回 `NOT_SUPPORTED`。

## 验证状态

0.8.1 实测：`node --check lib/client.js`、`node --check lib/client.bundle.js`、`npm run build`、`npm run check` 与 `npm test` 均通过（20 个 `node:test` 脚本 116 项 + `phone-actions` 33 项 = 21 个脚本 149 项，0 失败；含新增 `plugin-config-slot.test.mjs` 5 项）。隔离 DSH 0.4.0-rc.1 真实页面 13 项 UI 检查通过：已安装插件详情页显示「易控」唯一开关并可写回 `autoOpenScreenOnAction`（`false → true → false`），设置弹窗内不再出现「易控」分区或该开关，控制台 0 错误。既有跨版本验证（0.8.0 实测；0.8.1 仅静态核对四个版本均含 `plugins.bundle.config` 槽与 `configForms`，未逐版本重跑页面交互）：在隔离 `DSH_HOME`/临时 profile 与 Edge headless 页面上，DSH 0.2.2-rc.5、0.3.0-rc.4、0.3.0-rc.5、0.4.0-rc.1 四个本机版本均通过 Host 激活、插件进入 boot、`/easy-control-phone/api/config|status|history` 与 `/easy-control-phone/audio-worklet.js` 返回 200、样式注入且控制台 0 错误。`package.json` 两处 DSH 版本区间为 `>=0.2.0-rc.1 <0.5.0-0`，按 DSH 的 `includePrerelease` 规则覆盖 npm 已发布全部 33 个 0.2.x–0.4.x 版本；其余 29 个版本未逐一实跑（仅依据官方升级指南静态核对），不宣称逐版本动态通过。iOS 无真机与运行时，仅离线测试；`screen-off → screen-on → unlock` 真机复测仍冻结，音量键真实效果、安装/卸载成功链、Unicode 输入未验证；未在旧版本上执行真实手机连接、投屏、自动打开或历史交互。
