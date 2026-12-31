<p align="center">
  <img src="./assets/readme/hero-zh.svg" width="100%" alt="易控（Easy-Control-Phone）：在 DSH 右侧栏多设备投屏并反控安卓与 iPhone，支持独立焦点、可调整的持久化窗口，以及画面与 48 kHz 立体声同步转发">
</p>

# 易控（Easy-Control-Phone）

<p align="center">
  <a href="./README.en.md">English</a> · <strong>中文</strong> &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://github.com/shy786484/Easy-Control-Phone/actions/workflows/ci.yml"><img src="https://github.com/shy786484/Easy-Control-Phone/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
</p>

在 DSH 里处理任务时，回消息、看通知或刷视频不用反复拿起手机：安装本插件后，右侧栏会出现「手机」页签，把安卓设备或 iPhone 的实时画面与声音带到桌面，并可用电脑的鼠标和键盘反控。

**易控（Easy-Control-Phone）** 是上游 [`liyuhan7/dsh-phone-mirror`](https://github.com/liyuhan7/dsh-phone-mirror) 的独立增强版，提供多设备并行投屏、无中断的焦点切换、可调整并持久化的投屏窗口、手机操作 skill，以及操作时自动打开投屏与操作历史。npm 包名与运行标识为 `easy-control-phone`，GitHub 仓库与本地目录名为 `Easy-Control-Phone`。

<p align="center">
  <img src="./docs/example.png" width="100%" alt="DSH Desktop 右侧栏中的手机实时投屏界面示例，左侧为 DSH 对话区，右侧为投屏画面、状态栏与硬件工具栏">
</p>

## 工作原理

<p align="center">
  <img src="./assets/readme/architecture-zh.svg" width="100%" alt="easy-control-phone 双平台独立链路架构图：安卓走 scrcpy 5.0.1 与 ADB 隧道，iOS 27+ 走 CoreDevice 与本地 Python sidecar，共同汇入 DSH 侧边栏的 Worker 解码与 AudioWorklet 音频播放">
</p>

插件为安卓和苹果设备分别维护独立链路，不要求手机越狱或额外安装客户端：

| 维度 | 安卓 | iPhone / iPad（iOS 27+） |
| --- | --- | --- |
| 传输与控制 | `scrcpy 5.0.1` + 浏览器 WebCodecs | CoreDevice `DisplayService` + 隧道 HID 反控 |
| 画面与声音 | H.264 + Opus 48 kHz 立体声（音频需 Android 11+） | HEVC `hvcC` + AAC-ELD 48 kHz 立体声（原生分辨率） |
| 降级与运行时 | scrcpy 启动失败时切换为 `adb screencap` 轮询截图 | 音视频、触控与滚轮经由本地 Python sidecar |
| 无线连接 | USB 下执行 `adb tcpip 5555`；Android 11+ 支持无线调试配对 | USB 下完成 RemotePairing 并学习地址，也支持手填 IPv4 直连 |

两条链路共用侧边栏会话与媒体管线。收起侧边栏或切到其他页签时暂停媒体传输但保留设备连接，切回后从实时关键帧恢复；切换 DSH 对话时保持当前手机页签连接，只有关闭最后一个手机页签才释放设备会话。音视频解析与解码在 Worker 线程运行，声音通过 AudioWorklet 环形缓冲播放，设备不支持音频时自动降级为无声模式。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| DSH | `0.2.0-rc.1` 至 `0.4.x`（含已发布预发布版本；详见 `package.json` 的 `engines.dsh`） |
| Node.js | 20+（仅本地构建或开发时需要；adb 已随插件内置） |
| 电脑系统 | 内置 ADB 支持 Windows x64、macOS x64/arm64、Linux x64；其他平台/架构会得到明确的不可用提示；iOS 需本机 `usbmuxd` 可用 |
| 安卓设备 | 已开启并授权 USB 调试（各品牌入口见 [docs/debugging.md](docs/debugging.md)）；音频转发需要 Android 11+ |
| iPhone / iPad | **iOS 27+** 且已开启开发者模式；Windows 需安装 Apple Devices 或 iTunes；iOS 运行时随插件提供，无需手动安装 Python |

## 安装与上手

### 1. 安装插件

```bash
# 从本仓库安装当前 0.8.0（未创建独立发布 tag）
dsh plugin --profile <profile> add "github:shy786484/Easy-Control-Phone"
```

自 `0.8.0` 起，插件品牌统一为「易控（Easy-Control-Phone）」：npm 包名与运行标识为 `easy-control-phone`，中文显示名为「易控」，英文名为 `Easy-Control-Phone`。旧插件标识、CLI/skill 旧名、API 路径、存储键、兼容路由、旧环境变量与旧缓存目录均已移除；真实历史/截图目录迁移至 `$DSH_HOME/tmp/easy-control-phone`。仅上游归属（liyuhan7/dsh-phone-mirror）与无法改名的第三方 iOS 运行时包名/下载文件名保留，见 [THIRD-PARTY.md](THIRD-PARTY.md)。

- **安卓**：`adb` 及所需 DLL 已随插件内置在 `tools/platform-tools/`，插件启动和所有 adb 调用固定使用该副本，不需要也不能用 `adbPath`、`ADB_PATH` 或系统 `PATH` 覆盖。`adbPath` 配置项仅为兼容旧配置保留并被忽略。
- **平台与架构限制**：随包提供官方 platform-tools 的 Windows 版（`windows/adb.exe`，Windows x64 验证）、macOS 通用版（`macos/adb`，x64/arm64）和 Linux x64 版（`linux/adb`）。其他系统（如 FreeBSD）或 Linux ARM64 等不匹配架构会在状态与错误中明确提示不受内置 ADB 支持，不再回退外部 adb。
- **iOS**：Windows x64 运行时（嵌入式 Python + `pymobiledevice3` + `PyAV`，压缩包约 100 MB）随可选依赖安装；缺失时首次连接会从上游 `liyuhan7/dsh-phone-mirror` 的 `ios-runtime-v1` Release 下载到 DSH 数据目录下的 `easy-control-phone-ios-runtime/`，两者都不可用才回退到本机 Python 3.11+。

### 2. 连接安卓

1. 手机打开「开发者选项 → USB 调试」，插上数据线并在弹窗勾选「始终允许」。
2. 在 DSH 右侧栏点「+」添加「手机」页签，平台选「安卓」，选中设备后点「连接」。
3. 需要无线时，保持 USB 连接点底部「转无线」，插件会读取手机 WLAN 地址、切换到 `adb tcpip 5555` 并自动重连；Android 11+ 也可点「配对」输入无线调试地址与 6 位配对码直连。

### 3. 连接 iPhone / iPad

1. 手机打开「设置 → 隐私与安全性 → 开发者模式」，按提示重启确认。
2. 插上数据线并解锁手机，在「信任此电脑」弹窗点「信任」并输入锁屏密码。
3. 在「手机」页签将平台切到「iOS」，选中 `iPhone` 点「连接」。首次连接会自动准备运行时并挂载开发者镜像，全程保持手机亮屏解锁。
4. 无线连接：保持 USB 点「转无线」，验证无线地址后拔线，再选中 `iPhone (Wi-Fi)` 连接；或点「手填地址」输入 IPv4 直连；也可使用手机 5 GHz 个人热点。完整步骤与排查见 [docs/ios.md](docs/ios.md)。

连接成功后显示实时画面，顶部状态栏呈现 `设备名 · 分辨率 · 实时帧率`（例如 `iPhone · 1290×2796 · 60fps`）。

## 面板操作

- **多设备同时投屏**：可同时连接多台 Android / iPhone，每台设备以独立卡片刷新。点击卡片或顶部「当前操作」只切换显示与输入焦点，不中断任何设备的投屏会话；卡片右上角「断开」只结束该设备。
- **调整投屏窗口**：拖动卡片右下角斜纹手柄可单独调整宽高（`260–1600 × 220–1600 px`）；方向键每次微调 `20 px`，按住 `Shift` 为 `80 px`。双击手柄、按 `Enter` / `Home` 或点击标题栏循环按钮恢复默认布局。尺寸按设备保存在 `localStorage`，刷新或重连后保留。
- **画面与触控**：点按、长按、拖拽和滚轮作用于当前手机；画面发黑或卡住时点「重建画面」请求关键帧，「全屏 / 退出全屏」切换铺满窗口。
- **键盘**：点击画面接管键盘。安卓下英文和数字逐键注入，中文经剪贴板粘贴，`Esc` 释放焦点；iOS 下将电脑输入法切到英文后输入拼音，由手机输入法组字并在手机屏幕显示候选（手机端显示，不显示在电脑屏幕上），`Esc` 会转发给手机，`Ctrl+空格` 切换输入法，转动手机朝向会自动交还手机软键盘。
- **工具栏与声音**：底部功能按钮共用一条紧凑、按内容定宽的自适应按钮流——按钮以自然宽度为主，宽侧栏（约 760–800px 内宽）安卓与 iOS 的 12 个按钮均可一行排完，中等宽度（约 381–403px）自动换行为两行均衡排布（381–391px 为 6+6），窄侧栏（约 300–325px 及更窄）自动换行为三行 5+5+2 且无横向溢出、重叠或文字裁切（以上行数来自隔离无头 Edge 对同一 CSS/按钮 DOM 的离线宽度测量，微调后的 DSH 真实页面尚待复测）；不再固定三列等宽拉伸，按钮保持 30px 的紧凑高度与小间距（水平内边距 4px、图标文字间距 3px、列间距 3px、组末额外 5px 即组间 8px），行内余宽可适度分配但受 104px 最大宽度上限约束，零散末行按钮不会被撑成巨型；连接管理为最后一组，其末按钮右侧不再预留无视觉作用的额外间距。顺序仍按导航（返回 / Home / 任务）→ 快捷与系统（音量- / 音量+ / 全屏 / 电源 / 旋转 / 通知；iOS 按实际项含「控制」与动态「切横屏 / 切竖屏」）→ 连接管理（转无线、配对或手填地址、断开连接）排列，组间以额外间距区分。连接区的「配对 / 手填地址」展开表单仍为按钮流之外的独立整行块。安卓提供返回、Home、任务、音量-、音量+、电源、旋转、通知、全屏；iOS 提供 Home、任务、音量-、音量+、电源、旋转、通知、控制、全屏；所有按钮的功能、禁用条件、`title`、图标与文字保持不变，无按钮隐藏。喇叭按钮控制播放静音，置灰表示无音频流或缺少解码器；进入游戏后突然无声可点「重建音频」单独重连音频流。
- **画质**：档位有流畅 `720` / 标准 `1080` / 高清 `1600` / **原画**，仅对安卓生效；iOS 固定按原生分辨率出流。**原画**使用设备原生分辨率（不传 scrcpy `max_size`、不缩放）并至少使用 `20 Mbps` 码率（若 `videoBitRate` 配置更高则保留更高值）；切换档位只重连当前设备。
- **无线管理**：iOS 无线掉线后会在 90 秒内自动重连；点底部「断开连接」停止无线投屏并将无线条目移出列表，同时保留配对记录。

## 手机操作 skill（easy-control-phone）

插件通过 DSH skill provider 注册 `easy-control-phone`。用户提出操作手机类请求时，模型会自动加载该 skill，并调用其自带 CLI 操作已连接的 Android 手机或 iPhone，不需要外部客户端或额外开关。

- skill 文件：`skills/easy-control-phone/SKILL.md`；CLI 脚本：`skills/easy-control-phone/scripts/easy-control-phone.mjs`。
- 模型加载 skill 后执行 `node <资源目录>/scripts/easy-control-phone.mjs <action> [--key value ...]` 或 `node <资源目录>/scripts/easy-control-phone.mjs <action> --json '{"key":"value"}'`。
- 每次输出单行 JSON：成功 `{ok:true,action,device?,data,warnings?}`；失败 `{ok:false,action,error:{code,message,details?,retryable}}`。
- `node <资源目录>/scripts/easy-control-phone.mjs --help` 查看动作列表，`<action> --help` 查看参数。

| 分组 | 18 个动作 |
| --- | --- |
| 设备与选屏 | `list-devices`、`select-device`、`get-device-state` |
| 触控与按键 | `tap`、`long-press`、`swipe`、`press-key` |
| 屏幕与采集 | `screenshot`、`screen-on`、`screen-off`、`unlock`、`record-screen` |
| 应用与面板 | `install-app`、`uninstall-app`、`notification-panel` |
| 文本与文件 | `input-text`、`push-file`、`pull-file` |

- **多设备**：`--device` 可传完整 `deviceId`（如 `android:9429a549`）或 `serial`；显式传入不改变默认焦点。省略时按默认焦点或唯一可用设备解析；多台可用但无默认焦点返回 `DEVICE_AMBIGUOUS`。只有 `select-device` 会改变默认设备与输入焦点。
- **错误码**：`INVALID_PARAMS`、`PATH_NOT_ALLOWED`、`FILE_NOT_FOUND`、`FILE_IO_ERROR`、`DEVICE_NOT_FOUND`、`DEVICE_AMBIGUOUS`、`DEVICE_OFFLINE`、`ADB_UNAVAILABLE`、`SESSION_ERROR`、`NOT_SUPPORTED`、`UNLOCK_REQUIRES_USER`、`COMMAND_FAILED`、`TIMEOUT`、`INTERNAL_ERROR`；仅 `DEVICE_OFFLINE`、`ADB_UNAVAILABLE`、`SESSION_ERROR`、`TIMEOUT` 标记为可重试。
- **路径与平台**：本地路径须位于允许根内；默认托管输出目录为 `$DSH_HOME/tmp/easy-control-phone`，`EASY_CONTROL_PHONE_OUTPUT_DIR` 可改输出目录，`EASY_CONTROL_PHONE_ALLOWED_PATHS` 可追加允许根（以系统路径分隔符分隔）。APK ≤1 GiB、上传文件 ≤2 GiB；APK 须为 `.apk`，截图显式路径为 `.png`，录屏为 `.mp4`。Android 支持全部 18 个动作；iOS 复用现有 sidecar，仅支持点按、长按、滑动、已映射按键、通知/控制中心打开、可映射 ASCII 文本与自动会话，其余返回 `NOT_SUPPORTED`。
- **输入与安全**：安卓 `input-text` 优先复用或建立 scrcpy 会话并强制剪贴板粘贴（会覆盖设备剪贴板）；scrcpy 不可用且为安全 ASCII 时回退 adb 并附 `INPUT_FALLBACK` 警告，其余文本整次拒绝。`unlock` 仅解除无安全凭据的锁屏，遇到安全锁屏返回 `UNLOCK_REQUIRES_USER`，不绕过凭据；卸载应用、熄屏、覆盖文件等破坏性操作需先确认。

## 操作时自动打开投屏与操作历史

### 插件详情页开关

在 DSH「插件」页打开已安装的「易控（Easy-Control-Phone）」详情页，在「设置」标签中提供开关 **「操作手机时自动打开侧栏并投屏」**（Config 字段 `autoOpenScreenOnAction`，默认关闭，volatile 即时生效）；该开关不再出现在 DSH「设置」页面。也可在 profile 的 `cordis.patch.yml` 中为 `easy-control-phone` 设置 `autoOpenScreenOnAction: true`。

- **关闭时**：每次读取实时开关；关闭时宿主不广播自动打开事件，不自动打开或切换侧栏，不改变当前界面状态。
- **开启后**：对指定手机执行主动操作时触发——包括 15 个插件主动动作、DSH 工具中直接执行的带目标非只读 adb 操作，以及成功取得目标设备的无线连接/配对。触发后自动切换到右侧栏「手机」页签，并连接该设备投屏；若该设备已有运行中会话则只聚焦选中，不重建；若会话正在建立则只切换到该设备。同一设备的重复事件按目标去重，正在连接的设备不会重复发起连接。
- **不抢焦点、不丢事件**：若侧栏已展开且当前活动页签已是手机页签，则不重复打开页签；仅对目标设备补连接或聚焦（设备已连接且已聚焦时不重复动作）。SSE 打开页签失败时仍会继续派发连接/聚焦请求。

**触发范围**：

- **插件主动动作（15 个）**：`tap`、`long-press`、`swipe`、`screenshot`、`press-key`、`screen-on`、`screen-off`、`unlock`、`record-screen`、`install-app`、`uninstall-app`、`notification-panel`、`input-text`、`push-file`、`pull-file`。目标解析成功时，无论该动作随后执行成功或失败，都在执行前广播 `operation-start`；目标解析失败时仅当显式传入带 `android:`/`ios:` 前缀的 `device` 参数才回退广播；参数校验失败、未指定设备或裸 serial 解析失败不触发。`list-devices`、`select-device`、`get-device-state` 不触发（`select-device` 会改变默认设备，但不触发自动打开）。
- **DSH 工具中直接执行的 adb**：仅针对明确设备且非只读的操作触发——带 `-s serial` 且类别为设备操作（`operation`）的命令，以及顶层 `adb connect host:port`；宿主在命令真正执行（`next()`）前广播 `operation-start`。`adb devices`、`adb version` 等无目标查询，只读命令（含 `adb -s serial shell getprop`、`dumpsys`、`logcat` 等），以及 `tcpip`、`disconnect`、`pair`、`reverse`、`root`、`wait-for-*` 等其余连接管理或维持命令不触发。
- **连接管理路由**：`POST /easy-control-phone/api/adb/connect` 成功，以及 `POST /easy-control-phone/api/adb/pair` 配对成功且已取得可连接无线地址时触发；`/connect`（客户端自身连接，避免重复）、`/adb/tcpip`、`/adb/disconnect`、`/disconnect`、`/activate`、`/select` 不触发。
- **只读与边界**：客户端拒绝 `category='readonly'` 的事件；不保证独立终端、脚本或其他程序直接运行的 adb 触发自动打开。

**事件链路**：主动操作在开始前由动作层写入 `operation-start`（动作与目标设备元数据），完成后写入 `operation`；CLI 写入 `$DSH_HOME/tmp/easy-control-phone/events.jsonl`，宿主每秒轮询并通过 SSE `/easy-control-phone/api/events` 推送给前端。DSH 工具直接 adb 与连接管理路由由宿主在内存中广播 `operation-start`，不经事件日志重复广播；开关关闭时不广播。

### 操作历史

- **覆盖来源**：
  - **插件动作**：模型通过 `easy-control-phone` skill/CLI 调用的全部手机动作（成功与失败都记录，只读动作也记录但不触发自动打开）；记录脱敏摘要，并把该次动作实际触发的内置 adb 命令归并到 `commands`。
  - **DSH 工具里直接运行的 adb**：宿主通过 `tools/execute` 钩子观察 `pwsh`、`bash`、`terminal_send`（含 PTC 内层调用）命令中的 `adb` / `adb.exe` 调用，逐条记录摘要、设备（可解析 `-s` 时）、类别与结果；`devices`/`version`/`get-state`/`start-server` 等只读或连接管理命令也记录并标记。仅观察，不改命令参数、执行或结果。
  - **插件内部 adb**：Android provider 实际执行的低层 adb 命令在高级操作内归并进该操作的 `commands`，独立执行时单独记录；状态页周期性 `adb version` / `adb devices` 探测不逐次写入，避免刷屏。
  - **投屏画面与工具栏手动操作**：点击、长按、滑动、滚轮、键盘输入与 Home/返回/最近任务/音量/电源/旋转/通知/控制中心等操作；一次触摸从按下到抬起聚合为一条（点击/长按/滑动），连续键入合并为一条并只记字符数；插件界面的连接、断开、无线连接、转无线、配对与断开无线调试也记录成功或失败。
- **脱敏与字段**：每条记录含时间、耗时、动作、标题、来源（插件/ADB/投屏手动）、类别（设备操作/只读/连接管理）、脱敏摘要、成功/失败或后台运行中状态、错误码、设备与可选 `commands`。摘要保留动作/子命令、设备、坐标、按键等定位信息；输入文本只记字符数，文件路径只留文件名，URL 与 settings 写入值也脱敏，单条摘要最多 240 字符。
- **面板高度、折叠与清除**：历史面板顶部有横向拖拽手柄（`role=separator`）；可用鼠标/触屏上下拖动，或聚焦后按上下方向键、`PageUp`/`PageDown`、`Home`/`End` 调整列表高度（72–520 px，并受可用面板高度限制）；双击或按 `Enter`/空格折叠/展开。折叠后只在底部保留标题栏；折叠状态与高度保存在 `localStorage` 的 `easy-control-phone:history-panel:v1`，刷新后恢复。点「清除」后需在面板内联二次确认（「取消 / 确认清除」，不可撤销）；确认后调用 `DELETE /easy-control-phone/api/history` 并校验响应，成功后清空列表且计数归零，失败时保留记录并显示错误。清除与 5 秒轮询串行协调：清除期间跳过轮询，清除前发出的旧 GET 响应不会写回旧列表。
- **展示与筛选**：手机页签底部「操作历史」显示时间、来源/类别徽标、动作与摘要、设备；悬停可看完整摘要、内部命令与错误码。支持按手机、操作类型、来源、类别筛选，以及搜索动作、设备、摘要、内部命令或错误码（大小写不敏感）；可手动刷新，页签可见时每 5 秒自动更新。
- **存放与并发**：`$DSH_HOME/tmp/easy-control-phone/history.json`；可用 `EASY_CONTROL_PHONE_HISTORY_FILE` 指定其他路径，或设置 `EASY_CONTROL_PHONE_HISTORY_DISABLE=1` 仅保留内存记录。历史文件是跨进程唯一共享真相：每次读写前从磁盘重载并直接替换内存（不合并已过期的内存记录），任一进程清除后其他 CLI 进程不会把旧记录写回；保留损坏/缺失时回退内存、跨进程文件锁 + 原子重命名、最近 500 条上限与 `syncFromDisk` 首次只同步基线不当作新事件的语义，记录按时间倒序、不丢不重复。跨进程锁对 `EEXIST`/`EPERM` 等瞬时错误在 8 秒预算内重试，超时不再无锁写；原子重命名约 1.2 秒内退避重试并清理临时文件；已返回但暂未落盘的记录保留在内存并在后续持锁访问中合并重试（seq 冲突时重编号），持锁读取瞬时失败不会用过期快照覆盖磁盘；`clear` 无法获取锁或持久化失败时抛出错误（API 返回 500，界面保留记录并提示）。
- **接口**：`GET /easy-control-phone/api/history?device=&action=&source=&category=&q=&ok=&limit=&offset=`、`DELETE /easy-control-phone/api/history`（清除全部历史，跨进程生效）、`POST /easy-control-phone/api/history/manual`（投屏手动操作上报，仅受控动作且只接受本机同源）、`GET /easy-control-phone/api/events`（SSE）与 `GET /easy-control-phone/api/config`。
- **边界**：不经过 DSH 或插件的独立终端、脚本、其他程序直接运行的 adb 无法被插件截获，也不能触发自动打开或写入历史；经 DSH 工具识别的仅限命令行中可解析的 adb 调用，脚本内部调用、变量拼接等间接方式不保证记录或触发自动打开。后台/终端长任务的完成状态不由钩子追踪，记录标为「后台运行中」。

## 配置

在 profile 的 `cordis.patch.yml` 中按需覆盖默认项：

```yaml
- id: easy-control-phone
  config:
    maxSize: 1600
    maxFps: 60
    videoBitRate: 8000000
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `mode` | `auto` | 安卓模式：`auto` 优先 scrcpy，仍失败时降级为截图 |
| `maxSize` | `1280` | 长边像素上限（仅安卓，0–4096），可被面板画质档位覆盖；`0` 表示原画（原生分辨率） |
| `maxFps` | `60` | 编码帧率上限（仅安卓，0–120） |
| `videoBitRate` | `8000000` | 编码码率 bps（仅安卓） |
| `audio` | `true` | 是否转发设备声音；设备不支持时自动以无声启动 |
| `screencapIntervalMs` | `260` | 安卓截图降级模式的刷新间隔（ms，80–5000） |
| `adbPath` | 空 | 已废弃并忽略；仅为兼容旧配置保留，adb 始终使用插件内置副本 |
| `serverJar` | 空 | 自定义 `scrcpy-server.jar` 路径 |
| `iosWirelessHost` | 空 | 手动指定 iPhone 无线 IPv4（如 `10.4.53.159`），优先级高于自动学习的地址 |
| `autoOpenScreenOnAction` | `false` | 开启后 AI 执行主动手机操作（含 DSH 工具中直接执行的带目标非只读 adb、连接/配对成功）时自动打开侧栏并连接该设备投屏；若已停在手机页签会补连接或聚焦目标设备，正在展示同一设备时不重复切换；只读查询、无目标命令与独立终端/脚本直接运行的 adb 不触发；volatile，可在已安装插件详情页的「设置」标签修改 |

## 验证与已知限制

**已通过（0.8.1 本轮实测）**：

- 语法与构建：`node --check lib/client.js`、`node --check lib/client.bundle.js`、`npm run build`、`npm run check`（含 `build:check`）均退出码 0。
- 自动化回归：完整 `npm test` 退出码 0——20 个 `node:test` 脚本共 116 项通过、0 失败（新增 `plugin-config-slot.test.mjs` 5 项：覆盖 `plugins.bundle.config` 注册与设置页分区移除、唯一开关、类方法 `this` 绑定、开启/关闭、宿主拒绝/异常/保存中/不可用、表单快照订阅及 `form.state`/`form.mutate` 兼容；原有 `identity.test.mjs` 4 项、`history-clear` 10 项、`history-ui` 8 项、`history-autoopen` 9 项、`history-coverage` 15 项、`history-client` 7 项、`host-plugin` 4 项等保持通过），`phone-actions` 自定义断言 33 passed / 0 failed，共 21 个脚本 149 项通过。实测时 `DSH_HOME` 指向临时测试目录，不写真实用户历史。
- 隔离真实页面交互（DSH 0.4.0-rc.1，临时 `DSH_HOME`、临时 `probe` profile、Edge headless 1440×1000）：13 项 UI 检查全部通过——「插件 → 已安装 → 易控」详情页显示 `v0.8.1`、唯一开关及原说明；初始 `/easy-control-phone/api/config` 为 `false`，点击后 UI 显示「已开启」且宿主配置为 `true`，再次点击显示「已关闭」并恢复 `false`；设置弹窗导航仅有「通用设置/模型/Agent 预设/远程连接」等项，弹窗内无「易控」分区、无该开关；浏览器控制台 0 error/pageerror。
- 既有兼容加载验证（0.8.0 实测，0.8.1 未逐版本重跑页面交互）：**0.2.2-rc.5、0.3.0-rc.4、0.3.0-rc.5、0.4.0-rc.1** 四个本机已安装版本的 Host 激活、boot 图包含 `easy-control-phone`、`/easy-control-phone/api/config|status|history` 与 `/easy-control-phone/audio-worklet.js` 返回 200、页面注入插件样式（`dpmStyles=true`）且控制台 0 错误均通过；本次并核对四个版本的插件管理器都包含 `plugins.bundle.config` 槽与 `configForms`。

**兼容修复与边界**：

- **0.4.0-rc.1**：原 `0.7.5` 因 `engines.dsh` 止于 `0.4.0` 被整个 bundle 跳过（日志 `skipping profile bundle ... incompatible`，路由全 404）；现将 `package.json` 两处版本声明统一为 `>=0.2.0-rc.1 <0.5.0-0`。DSH 使用 `semver.satisfies(..., { includePrerelease: true })` 判定，经该规则核对覆盖 npm 已发布的全部 33 个 `0.2.0-rc.1`–`0.4.0-rc.1` 版本（并覆盖 0.4.x 后续补丁，拒绝 0.5.0）。0.4.0 的 React 19.3、`ui-react/ui-slots` 动态包与 `cordis-event-options` 均不需改本插件 JS。
- **0.2.x / 0.3.x**：0.2.2-rc.5、0.3.0-rc.4、0.3.0-rc.5 的 Host/HTTP/Client 均已实测通过，无需修改 JS。兼容说明：0.2.2 无独立 `dsh-client-ui-slots` 包、React 为 18.2，客户端入口对其 manifest inject 中未知包直接忽略并沿用共享 React 模块表；0.2.3-alpha.2 起 React 19 与动态 `ui-slots` 由 0.3.0+ 实测覆盖。为更早的 0.2.x/alpha 环境对 `sidebarRight.registerCloseHandler` 与 `sidebarRightTabs.register` 增加存在性保护（缺失时跳过注册而不是抛错）。`engines.dsh` 在 0.2.1-alpha.3 及之前不生效，旧版本按 `peerDependencies` 检查，`@deepseek-ai/cordis >=4.0.0 <5` 与 `@deepseek-ai/schemastery >=3.18.0 <4` 覆盖 0.2.0-rc.1 起的依赖版本。
- **未逐一实跑的版本**：npm 已发布的 33 个 0.2.x–0.4.x 版本中，其余 29 个（0.2.0/0.2.1 早期、0.2.2-rc.1–rc.4、0.2.3-alpha.*、0.3.0-alpha.1/rc.1–rc.3、0.4.0-alpha.1–3）未下载安装逐版本运行；已按官方升级指南逐项静态核对（0.2.0-rc.1 关键包 API 静态存在），但不得视为逐版本动态通过。若在这些历史预发布/alpha 上使用，请先按上文隔离运行方式验证。
- **单次实测精度限制**：每版本只做一次代表性隔离启动（Host/路由/Client 页面注入与控制台 0 错误），未在旧版本上执行真实手机连接/投屏/自动打开/历史交互；0.8.1 在 0.4.0-rc.1 隔离实例中额外验证了插件详情页配置开关与设置页分区（13 项 UI 检查），仍未在旧版本上执行真实手机/自动打开等交互；这些功能的完整页面级验证见此前 0.7.x 的虚拟 DSH E2E 与真实设备只读操作，不代表所有旧版本。
- **内置 ADB 平台实测范围**：仅 Windows x64 完成运行验证；macOS universal 与 Linux x64 二进制随包提供并已核对官方来源、架构与文件，但未在对应系统运行验证。
- **`screen-off → screen-on → unlock`**：真机复测永久冻结（历史事故：`screen-on` 后 CLI 子进程异常退出 `3221226505`，设备停在安全锁屏并由用户手动解锁；根因仅为高置信度假设，尚未证实）。离线 fake-adb 回放正常；`locked:false` 只表示当前无锁屏遮挡，不代表设备未设置安全凭据。
- **音量键真实效果**：`volume_up`/`volume_down`/`volume_mute` 返回 `delivered:true` 仅表示事件已下发；实测 `STREAM_MUSIC` 无可观察变化，真实效果未证实。
- **应用安装/卸载成功链**：自建无害探针 `dev.easycontrolphone.verify` 安装被 OEM 拒绝（`INSTALL_FAILED_USER_RESTRICTED`），错误路径已验证，成功链未通过。
- **iOS 真机**：本机没有可用 iPhone 或运行时，仅离线 fake 与单元测试。
- **Unicode/emoji `input-text`**：未做独立真机注入，仅离线测试；真机 ASCII 注入曾覆盖设备剪贴板，且原内容不可恢复。

## 常见问题

<details>
<summary><strong>手机已插线，但 <code>adb devices</code> 为空</strong></summary>

Windows 可能把 USB 接口绑定到了厂商驱动（例如华为 HDB）。打开设备管理器，将驱动切换为「Android ADB Interface」，或安装 Google USB Driver 后重新指定。

</details>

<details>
<summary><strong><code>dsh plugin</code> 提示无法修改 desktop profile</strong></summary>

desktop profile 由 Electron 管理。直接编辑该 profile 的 `package.json`，在 `dependencies` 中添加 `"easy-control-phone": "link:D:/path/to/easy-control-phone"`，将 `"easy-control-phone"` 加入 `dsh.profile.bundles`，然后运行 `pnpm install`。

</details>

<details>
<summary><strong>画面正常，但没有声音</strong></summary>

先看喇叭按钮是否置灰：安卓可访问 `/easy-control-phone/api/status` 查看 `session.audio` 与 `session.audioCodec`；iOS 置灰表示本机缺少 AAC-ELD 解码器。按钮可用却无声时，请检查电脑与手机音量、确认当前 App 未禁止音频捕获，或点「重建音频」。

</details>

<details>
<summary><strong>iPhone 无线连不上，或校园网 / 企业 Wi-Fi 下抖动</strong></summary>

校园网与企业 Wi-Fi 常屏蔽组播或启用 Proxy ARP，导致 mDNS 发现失效或无线抖动。可先插 USB 刷新学到的地址，或使用「手填地址」；无线流畅度差时建议用 5 GHz 手机热点或 USB 数据线。详见 [docs/ios.md](docs/ios.md)。

</details>

<details>
<summary><strong>画面发黑，或帧率只显示个位数</strong></summary>

安卓部分付费视频 App 启用了 DRM 保护，安全通路仅输出黑屏。手机画面静止时编码器不发送新帧，帧率显示个位数属正常现象。

</details>

## 文档与许可

- [docs/ios.md](docs/ios.md)：iPhone / iPad 连接流程、无线建议与故障排查
- [docs/debugging.md](docs/debugging.md)：各品牌安卓手机开启 USB 调试与无线调试的方法
- [docs/skill.md](docs/skill.md)：手机操作 skill 的目录、动作参数与边界
- [CHANGELOG.md](CHANGELOG.md)：版本变更记录
- [THIRD-PARTY.md](THIRD-PARTY.md)：第三方组件与许可清单

本插件主体采用 MIT 许可，详见 [LICENSE](./LICENSE)。
