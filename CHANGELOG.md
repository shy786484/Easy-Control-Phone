# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。
`easy-control-phone` 是基于上游 [`liyuhan7/dsh-phone-mirror`](https://github.com/liyuhan7/dsh-phone-mirror) 的 `v0.2.4` / `main` 衍生的独立增强版本，发布在 [`shy786484/Easy-Control-Phone`](https://github.com/shy786484/Easy-Control-Phone)。上游项目及其历史名称、归属与许可保持不变；本仓库自 `0.8.0` 起统一品牌为「易控（Easy-Control-Phone）」，旧的自用名称、命令与兼容标识已全部移除（`0.3.0`–`0.7.x` 中关于旧名与保留兼容标识的记载仅作历史记录）。`0.5.0` 起安装与运行身份独立；`0.6.0` 曾提供外部工具协议服务，相关实现已在 `0.7.0` 移除并改为 skill 包。

## [0.9.0] - 2027-01-02

### Added

- **入口切换不再重建投屏**：设备运行时由工作区唯一持久根承载，中心和右侧栏只交接交互权；切入口时复用同一连接、引擎、设备卡和画布，失权端只静音并释放瞬时触摸/输入法，真正断开或清理时才停止引擎。投屏窗口大小提升为共享状态。
- **自适应工作区与自由布局**：12 个快捷操作整体位于舞台上方，随容器宽度按 2/4/6/12 列排布并自动换行，配对等表单保持原行为。中心在宽屏为全高工作台，超宽为设备/工作区/历史三列；两列可拖拽分隔，历史列和侧栏历史窗格可调大小并记忆，支持键盘、取消手势与重置。设备投屏窗口取消 1600px 宽高硬封顶，随可见空间限制。
- **操作历史统一为共享组件**：中心与右侧栏复用同一面板、数据源和筛选搜索，支持按设备/动作/来源/类别/仅失败组合筛选、按动作设备命令错误码搜索、分页加载更多、二次确认清除、按自然日分组和结果徽标。首次默认折叠并记住上次展开/折叠选择，中心与侧栏、同源窗口同步，旧版明确保存的偏好及自定义高度继续有效。
- **统一“易控”标识与清晰显示**：新单色机框双滑杆矢量标记用于快捷入口、中心标志、右栏条目和包图标；深/浅主题使用语义色覆盖按钮常规/悬停/激活/禁用、输入文字与占位符、状态徽标及说明文字；SVG 图标与按逻辑空间分档的流式字号、间距和圆角适配高分辨率与高 DPI。

### Changed

- 快捷操作集中于顶部后移除原右侧工具坞；高分辨率下按容器宽度扩展列宽，历史区在紧凑折叠与可调窗格之间切换，不修改宿主外层导航宽度。
- 操作历史旧的最小高度裁剪、固定摘要头和重复标题由共享分区布局与动态比例尺寸取代，自然日分组仅帮助阅读，不改变记录时间或接口。

### Fixed

- 修正窄侧栏下工具区被压缩导致历史覆盖操作区、历史把柄测量错误、切换入口后控制状态丢失或重复创建引擎，以及高 DPI 下小字号/位图标识不够清晰的问题。
- 折叠后不再渲染筛选、列表、刷新、清除确认、提示或拖拽把柄；超宽三列折叠时释放历史列宽度，重新展开恢复原列宽。

### Verification

- 仓库检查：`node --check lib/client.js`、`npm run check`（含构建一致性）与 `npm test` 通过；26 个测试脚本共 186 项通过、0 失败，覆盖运行时保活、共享历史控制器/界面/分页、布局偏好、高分辨率样式与折叠状态同步。
- 真实 Edge（隔离 DSH profile 和临时 `DSH_HOME`）：高分辨率阶段深色、浅色共 24 组检查无重叠或裁切，两阶段对比度审计共 8001 个可见文本样本，深/浅最低分别 4.97:1、4.93:1；后续在真实页面复验 1920 深/浅主题、侧栏展开/折叠与拖拽、键盘调整、重置、刷新恢复、超宽历史列回收和空/少量/大量历史显示，相关运行控制台无错误。各阶段按当轮改动分别实测，不表示对最终产物重跑了全部历史视觉矩阵。
- 真机与边界：Android 真实设备用于连接、控制、静音保持、断开释放及投屏窗口放大；阴影图标与高分屏使用矢量/高 DPI 渲染实测，实体 4K 屏和 iOS 真机未验证。旧 DSH 0.2.x–0.4.x 的逐版记录见 0.8.1 及以前条目，本轮未逐版重跑，不将历史兼容结果表述为所有版本的新实测。

## [0.8.1] - 2026-12-29

### Changed

- **“操作手机时自动打开侧栏并投屏”开关移至已安装插件详情页**：移除 DSH「设置」页面的「易控」设置分区及图标注册，改为通过官方 `plugins.bundle.config` 槽显示在「插件 → 已安装 → 易控」详情页（key 为包名 `easy-control-phone`）。DSH 0.4.x 的详情页未向该槽传表单，组件由本插件注入共享 `configForms` 表单（切换时通过 `mutate` 原子写回），并兼容页面按契约传入 `form.state`/`form.mutate`。`autoOpenScreenOnAction` 配置键、默认值 `false`、volatile 即时生效与自动打开/不抢焦点逻辑不变；详情页只提供原开关及保存中、宿主拒绝、异常与不可用提示。

### Verification

- `node --check lib/client.js`、`node --check lib/client.bundle.js`、`npm run build`、`npm run check`（含 `build:check`）均退出码 0；完整 `npm test` 退出码 0：20 个 `node:test` 脚本共 116 项通过、0 失败（新增 `scripts/plugin-config-slot.test.mjs` 5 项，覆盖槽注册/设置页分区移除、唯一开关、类方法 `this` 绑定、成功/拒绝/异常/保存中/不可用、快照订阅与 `form.state`/`form.mutate` 兼容），`scripts/phone-actions.test.mjs` 输出 `33 passed, 0 failed`，共 21 个脚本 149 项；测试使用临时 `DSH_HOME`，不写真实用户历史。
- 隔离 DSH 0.4.0-rc.1 真实页面（临时 `DSH_HOME`、临时 `probe` profile、Edge headless 1440×1000）13 项 UI 检查通过：已安装插件详情页显示「易控 v0.8.1」及唯一开关，初始 `/easy-control-phone/api/config` 为 `false`，点击后显示「已开启」且宿主配置为 `true`，再次点击显示「已关闭」并恢复 `false`；设置弹窗导航仅含「通用设置/模型/Agent 预设/远程连接」等项，弹窗内无「易控」分区或该开关；浏览器控制台 0 error/pageerror。
- 本次仅对 0.4.0-rc.1 执行 UI 交互验证；0.2.2-rc.5、0.3.0-rc.4、0.3.0-rc.5、0.4.0-rc.1 静态核对均含 `plugins.bundle.config` 槽与 `configForms`，旧版本未重跑页面交互。真实 web profile 升级、插件状态与安装目录逐文件校验见本轮交付说明。

## [0.8.0] - 2026-12-29

### Added

- **DSH 0.2.x–0.4.x 兼容**：`engines.dsh` 覆盖 npm 发布的全部 33 个版本（0.2.0-rc.1 至 0.4.0-rc.1，含各 alpha/rc）及 0.4.x 后续补丁。Host/HTTP/Client 隔离实测覆盖本机已安装的 0.2.2-rc.5、0.3.0-rc.4、0.3.0-rc.5、0.4.0-rc.1；其余 29 个版本未逐一实跑（见 Verification 与 Limits）。
- **插件品牌与元数据**：中文名「易控」、英文名 Easy-Control-Phone；新增 `locale/zh.json`、`locale/en.json` 与图标导出，使 DSH 插件管理与设置显示「易控」；描述与文档同步更新。
- **新的数据目录**：历史、事件与截图默认存放于 `$DSH_HOME/tmp/easy-control-phone`；真实环境的既有历史与截图从旧目录迁移而来（内容、条数、截图保持一致），然后删除旧目录。

### Changed

- **全量改名**：npm 包名与运行标识改为 `easy-control-phone`；本地仓库目录与 GitHub 仓库更名为 `Easy-Control-Phone`（`https://github.com/shy786484/Easy-Control-Phone`）；插件 id、客户端模块/CSS id、API 与资源路由、页签 id/kind、CLI 命令、skill 名与目录、环境变量、存储键、日志前缀、注释、文档、README、CHANGELOG 与打包产物均改用新名称。
- **移除旧身份与兼容层**：删除旧路由别名及其检测逻辑、旧路径别名、旧存储键、旧环境变量与旧缓存/运行时目录名；不保留旧名称的 CLI 或包别名。唯一保留的旧字面为上游归属（`liyuhan7/dsh-phone-mirror`、版权与 License 归属）及无法改名的第三方可选依赖包名 `dsh-phone-mirror-ios-runtime-win32-x64` 与下载文件名。
- 版本由 `0.7.5` 升至 `0.8.0`；GitHub 远程仓库与本地仓库目录已改名，`origin` 已更新，旧的冗余远程分支已删除。

### Fixed

- **DSH 0.4.x 被 `engines.dsh` 整体跳过**：旧声明的三段范围止于 `<0.4.0-0`，0.4.0-rc.1 启动日志报 `skipping profile bundle … incompatible with dsh 0.4.0-rc.1`，插件路由全 404。两处版本声明（顶层 `engines.dsh` 与 `dsh.engines.dsh`）统一改为 `>=0.2.0-rc.1 <0.5.0-0`；DSH 以 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 判定。用 DSH 自带 semver 核对该范围匹配全部 33 个目标版本并拒绝 0.5.0；0.2.x/0.3.x/0.4.x 三个区间实测通过。
- **早期 0.2.x 客户端注册保护**：对 `sidebarRight.registerCloseHandler` 与 `sidebarRightTabs.register` 加存在性检测，缺失时跳过注册而不是让客户端 `apply` 抛错（已安装的四个版本中两者都存在并可工作；0.2.2-rc.5 无独立 `dsh-client-ui-slots` 包时其加载器会忽略未知 inject，React 18.2 与 React 19.3 均由共享模块表提供且插件 hooks 兼容）。`lib/client.js` 除该保护与显示名更新外无兼容改动。
- **测试不再写入真实用户历史**：`scripts/wireless-disconnect.test.mjs` 现在自建临时 `DSH_HOME`，整套 `npm test` 在真实环境变量指向用户 profile 时也不会把模拟连接记录写进真实数据目录。

### Verification

- `node --check lib/client.js`、`node --check lib/client.bundle.js`、`npm run build`、`npm run check`（含 `build:check`）退出码均为 0；完整 `npm test` 退出码 0：19 个 `node:test` 脚本共 111 项通过、0 失败（含新增 `scripts/identity.test.mjs` 4 项），`scripts/phone-actions.test.mjs` 输出 `33 passed, 0 failed`，20 个脚本合计 144 项。
- 兼容性冒烟（隔离 `DSH_HOME`、临时 `probe` profile、真实 Edge headless 页面）：`0.2.2-rc.5`、`0.3.0-rc.4`、`0.3.0-rc.5`、`0.4.0-rc.1` 均通过——Host 激活、boot 图包含 `easy-control-phone`、`/easy-control-phone/api/config`、`/api/status`、`/api/history`、`/easy-control-phone/audio-worklet.js` 全部 200、页面 `dpmStyles=true`、console 0 错误。`0.4.0-rc.1` 修复前复现为 bundle 被跳过、路由 404；修复后同套检查通过。
- 33 个 npm 版本的 `engines.dsh` 匹配与边界用 `semver` 7.8.6（`includePrerelease: true`）核对；详细证据见本轮交付说明。

### Limits

- 33 个目标 npm 版本中实际动态运行验证的是本机已安装的 4 个（0.2.2-rc.5、0.3.0-rc.4、0.3.0-rc.5、0.4.0-rc.1）；其余 29 个版本（0.2.0/0.2.1 早期、0.2.2-rc.1–rc.4、0.2.3-alpha.*、0.3.0-alpha.1/rc.1–rc.3、0.4.0-alpha.1–3）仅按官方升级指南与关键 API 静态核对，未下载逐版本运行，不宣称其动态通过。
- 每版本只做一次代表性隔离启动与 Client 页面注入检查，未在旧版本上执行真实手机投屏/操作/自动打开/历史交互；测试不发送真实手机控制指令。真实 web profile 的旧插件卸载、数据迁移与新包安装核验结果见本轮交付说明。


## [0.7.5] - 2026-12-24

### Added

- **底部工具栏改为紧凑、按内容定宽的自适应按钮流**：用户截图中的底部工具栏原为固定三列/等宽按钮——导航三列、快捷区音量- / 音量+ / 全屏三列、系统按键安卓三列或 iOS 两列 2×2、连接管理自适应网格，每个短文案按钮被拉成约 1/3 行宽并占用 4 行。现移除固定网格/等宽拉伸，把 `dpm-nav-bar`、`dpm-tools`（含音量、画面、系统组）与 `dpm-wire` 的全部按钮展平进 `.dpm-toolbar` 的 flex-wrap 流：
  - 按钮保持单行图标+文字、30px 紧凑高度、3px 组内列间距、4px 水平内边距与 3px 图标文字间距；以自然内容宽为主，`flex: 1 1 auto` 仅适度分配行内余宽且 `max-width: 104px` 封顶，`min-width: max-content` 防止图标/文字被压缩裁切，零散末行按钮不会被拉成巨型。
  - 二次紧凑度微调后（隔离无头 Edge 对同一 CSS/按钮 DOM 离线测量 280–830px，非 DSH 页面实测）：宽侧栏（约 760–800px 内宽）安卓与 iOS 的 12 个按钮均可一行排完；中等宽度（约 381–403px）两平台为两行均衡排布（381–391px 为 6+6）；窄侧栏（约 300–325px）两平台为三行 5+5+2，无孤立单按钮；无需视口媒体查询或隐藏按钮。
  - 保留分组顺序与额外组间距：导航（返回 / Home / 任务）→ 快捷与系统（音量- / 音量+ / 全屏 / 电源 / 旋转 / 通知；iOS 按 `IOS_TOOL_GROUPS` 实际项含「控制」与动态「切横屏 / 切竖屏」）→ 连接管理（转无线 / 配对或手填地址 / 断开连接）；每组末按钮留额外 5px 右间距（叠加列间距共 8px，组内保持 3px）；连接管理是最后一组，其末按钮右侧不再留无视觉作用的额外间距。
  - 全部 `TOOL_GROUPS` / `IOS_TOOL_GROUPS` 按钮、动态文案、`title`、`aria-label`、`onClick`、禁用条件、busy 状态与图标保持不变，无按钮隐藏或删除。
  - Android `pairing` 展开的配对表单（配对地址 / 6 位配对码 / 配对 / 取消 / 通知 / 连接地址）与 iOS `iosAddressOpen` 手填地址表单继续作为 `.dpm-dock` 中按钮流之外的独立整行 `.dpm-pair` 块，不参与按钮流；`.dpm-pair` 样式未改，既有历史面板、自动打开、拖拽/折叠/清除逻辑保留。
- **测试更新**：`scripts/history-ui.test.mjs` 由 7 项调整为 8 项：原“固定三列等宽网格”断言拆分为“Android/iOS 按钮完整性与顺序、动态文案与属性保留、配对/手填表单独立于按钮流”和“紧凑自适应按钮流样式、尺寸与伸展上限、组间距、不隐藏按钮”；其余历史控制器、历史面板、自动打开、客户端历史、清除与覆盖测试不削弱、不删除。二次微调同步 `gap: 5px 3px`、`padding: 0 4px`、`gap: 3px`、组末 `margin-right: 5px` 及“连接管理末按钮不再带组尾 margin”的静态断言，其余断言保留不削弱。`npm test` 现为 18 个 node:test 脚本共 107 项（`history-clear` 由 7 项增至 10 项：新增锁 `EPERM` 并发注入、锁等待超时与重命名/读取瞬时失败下待落盘记录保留恢复及 `clear` 失败显式报错、过期锁清理三项确定性回归），`phone-actions` 自定义断言 `33 passed, 0 failed`，19 个脚本合计 140 项。并发持久化修复后本机连续完整运行 `npm test` 2 次均退出码 0（18 个 node:test 脚本 107 项 `✔` 全部通过、0 失败，加 `phone-actions` 共 140 项）；`history-clear` 连续运行 10 次均 10/10 通过，`history-coverage` 连续 3 次均 15/15 通过。原 4 进程并发丢末条根因与修复见 Fixed。

### Changed

- `package.json` 版本由 `0.7.4` 升至 `0.7.5`；`lib/client.bundle.js` 由 `npm run build` 重建并通过 `build:check`，bundle 内含 `dpm-toolbar`、`display: contents`、`gap: 5px 3px`、`padding: 0 4px`、`max-width: 104px` 等新布局标记，同时保留 `dpm-history`、`AUTO_OPEN_ACTIONS`、`shouldAutoOpenForEvent` 等自动打开与历史面板代码。
- 中英文 `README.md` / `README.en.md` 与 `docs/skill.md` 同步 0.7.5 安装示例、紧凑自适应工具栏与按钮尺寸上限描述、配对/手填地址独立块说明、测试数字及验证边界；既有未验证边界保留。`skills/easy-control-phone/SKILL.md` 与 `lib/index.js` 未改动；并发持久化修复另行改动 `lib/phone/history.js` 并增强 `scripts/history-clear.test.mjs`（见 Fixed）。

### Fixed

- **跨进程并发写入丢失末条历史记录（根因修复）**：根因是 Windows 上 `mkdirSync(lock)` 在锁目录删除/重建竞争瞬间返回非 `EEXIST` 的 `EPERM`，旧 `withLock` 对该错误立即 `break` 并在未持锁时执行 `record` 的“重载磁盘 → 追加 → 原子重命名”，多进程读-改-写相互覆盖，导致 4 进程各写 130 条后磁盘仅保留到 seq 519（期望 21..520）且 `record` 已返回成功。修复 `lib/phone/history.js`：锁创建对 `EEXIST`/`EPERM`/`ENOENT`/`EACCES` 等瞬时错误在等待预算内重试，超时后绝不再无锁执行（`record` 保留为待落盘记录、不抛错破坏工具调用，`clear` 抛出错误由 API 返回 500）；释放锁校验归属并重试，过期锁二次确认后原子改名隔离清理；原子重命名在约 1.2 秒预算内退避重试并清理失败临时文件；持锁读取遇到瞬时错误时不以过期内存快照覆盖磁盘；已返回但未落盘的记录在内存保留、磁盘重载时合并并在后续持锁访问或轮询中重试补齐（同毫秒同 seq 碰撞时重编号，不静默丢弃）。不改历史 JSON 格式与对外字段/返回结构。

### Limits

- 工具栏二次微调只用隔离无头 Edge 对同一 CSS/按钮 DOM 做 280–830px 离线渲染测量，未在 DSH 真实页面或虚拟 DSH 中复测；离线测量中目标宽度达标，但非目标宽度仍存在孤立末行区间（Android 326–345px 为 5+6+1、618–689px 为 11+1；iOS 346–374px 为 6+5+1、652–723px 为 11+1），且 305px 窄档末行 2 个按钮被拉伸至 `max-width: 104px` 上限、右侧留空约 91px；`display: contents` 展平组容器后 `role="group"`/`aria-label` 在真实浏览器无障碍树的暴露情况仍待确认。
- 历史并发持久化已按 Fixed 加固；残余边界：`record` 保持既有“持久化异常不向调用方抛错”的语义，磁盘长期不可写或进程在恢复前退出时，已返回但尚未落盘的记录只存在于内存、会随进程退出丢失；跨进程 `clear` 与另一进程尚未落盘的待写记录并发时没有全局代际校验。真实浏览器历史面板与真实 profile 的验证边界见下。
- 历史面板拖拽/键盘调高、折叠持久化、清除内联二次确认与失败提示仍只有源码静态与离线测试覆盖；真实 web profile 未部署 `0.7.5`，真实操作历史未改动，不执行真实手机操作。

### Verification

- `node --check lib/client.js` 与 `node --check lib/client.bundle.js` 退出码 0；`npm run build` 生成含新标记的 `lib/client.bundle.js`；`npm run check`（含 `build:check`）退出码 0。
- `npm test`：最终状态连续完整运行 2 次均退出码 0——18 个 node:test 脚本共 107 项 `✔` 全部通过、0 失败（`ios-presenter` 10、`ios-video` 6、`ios-audio` 5、`ios-wireless-host` 2、`wireless-disconnect` 9、`ios-runtime` 3、`android-direct` 2、`android-crop` 2、`quality-original` 3、`skill-package` 6、`host-plugin` 4、`history-autoopen` 9、`clear-reverse` 2、`adb-bundled` 4、`history-coverage` 15、`history-client` 7、`history-clear` 10、`history-ui` 8），`scripts/phone-actions.test.mjs` 自定义断言输出 `33 passed, 0 failed`，19 个脚本合计 140 项。`history-clear` 单独连续 10 次均 10/10 通过（每次约 5.5–7.1 秒），`history-coverage` 单独连续 3 次均 15/15 通过。修复前诊断：10 轮 4 进程压力脚本 8 轮通过、2 轮失败，失败轮均出现 `mkdirSync(lock)` `EPERM` → `lock-missed` 无锁执行，持久化失败计数为 0；增强后的 10 项 `history-clear` 在旧实现副本上 7 通过/3 失败（含 3 次 `rename-without-held-lock`），修复后 10/10 通过。`node --check lib/phone/history.js` 退出码 0。
- `npm pack --pack-destination dist` 重新生成并覆盖同版本 `dist/easy-control-phone-0.7.5.tgz`：包内 `package.json` 版本 `0.7.5`、59 个文件，包含新版 `lib/client.bundle.js`（含 `dpm-toolbar` 等标记）、与工作区一致的修复版 `lib/phone/history.js` 及更新后的 README / README.en / CHANGELOG / docs/skill.md；旧版 `dist/easy-control-phone-0.7.0.tgz` 至 `0.7.4.tgz` 保留未动。

## [0.7.4] - 2026-12-24

### Added

- **自动打开投屏覆盖直接 adb、失败动作与连接管理**：
  - **DSH 工具中直接执行的 adb**：宿主 `tools/execute` 钩子仅对“针对明确设备且非只读”的操作——带 `-s serial` 且类别为 `operation` 的命令，以及顶层 `adb connect host:port`——在 `next()` 执行前广播 `operation-start`（`action='adb'`，按目标设备去重）。无目标命令、只读查询（`adb devices`、`adb -s serial shell getprop`/`dumpsys`/`logcat` 等）与 `tcpip`、`disconnect`、`pair`、`reverse`、`root`、`wait-for-*` 等均不触发。
  - **插件主动动作**：`tap`、`long-press`、`swipe`、`screenshot`、`press-key`、`screen-on`、`screen-off`、`unlock`、`record-screen`、`install-app`、`uninstall-app`、`notification-panel`、`input-text`、`push-file`、`pull-file` 共 15 个动作在目标解析成功时，无论随后执行成功或失败都在执行前广播 `operation-start`；目标解析失败时仅对显式带 `android:`/`ios:` 前缀的 `device` 参数回退广播；参数校验失败、未指定设备或裸 serial 解析失败不广播；`list-devices`、`select-device`、`get-device-state` 只读动作不触发。
  - **连接管理路由**：`POST /easy-control-phone/api/adb/connect` 成功，以及 `POST /easy-control-phone/api/adb/pair` 配对成功且已取得可连接地址时触发（`adb-connect`、`adb-pair`，仅成功）；`/connect`（客户端自身连接，避免重复）、`/adb/tcpip`、`/adb/disconnect`、`/disconnect`、`/activate`、`/select` 不广播。
  - **客户端处理**：`AUTO_OPEN_ACTIONS` 放行 `adb`、`adb-connect`、`adb-pair`；`shouldAutoOpenForEvent` 拒绝 `category='readonly'`；事件请求按目标设备去重排队；`connectingTargetsRef` 防止同一设备并发连接；SSE `openTab` 失败时仍继续派发连接/聚焦请求；每次读取实时开关，开关关闭时不触发、宿主不广播。
- **可调整、可折叠、可清除的操作历史面板**：顶部新增横向拖拽手柄（`role=separator`），支持鼠标/触屏拖动与键盘（上下方向键、`PageUp`/`PageDown`、`Home`/`End`）调整列表高度，范围 72–520 px 并受可用面板高度限制；高度与折叠状态持久化在 `localStorage` 的 `easy-control-phone:history-panel:v1`。新增折叠/展开按钮，折叠后只在底部保留标题栏。新增清除历史按钮，点击后需在面板内联二次确认（“取消 / 确认清除”，不可撤销）；确认后调用 `DELETE /easy-control-phone/api/history` 并校验响应，成功后清空列表且计数归零，失败时保留记录并显示错误；清除与 5 秒轮询串行协调，避免在途旧响应写回旧列表。
- **底部工具栏分组重排**：导航按钮等宽（Android 返回 / Home / 任务三列，iOS Home / 任务两列）；快捷区一行三列（音量- / 音量+ / 全屏）；系统按钮 Android 三列（电源 / 旋转 / 通知）、iOS 两列 2×2（电源 / 旋转 / 通知 / 控制）；连接管理（转无线、配对或手填地址、断开连接）单独一行自适应网格。所有按钮的功能、禁用条件、`title` 与文字保留，不隐藏按钮。
- **测试更新**：新增 `scripts/history-clear.test.mjs`（7 项：跨进程清除/不复活/基线与并发等）与 `scripts/history-ui.test.mjs`（7 项：清除控制器竞态、历史面板源码、工具栏分组源码）；扩展 `scripts/history-autoopen.test.mjs`（9 项）、`scripts/history-coverage.test.mjs`（15 项）、`scripts/history-client.test.mjs`（7 项）、`scripts/host-plugin.test.mjs`（4 项）与 `scripts/phone-actions.test.mjs`（33 项）覆盖直接 adb/失败动作/连接管理自动打开、界面与跨进程清除行为。

### Fixed

- **清除操作历史后旧记录被其他进程写回**：`lib/phone/history.js` 的 `reloadFromDisk` 改为以磁盘记录直接替换内存（不再合并旧内存），任一进程 `clear()` 后其他 CLI 进程或旧实例不会把已清除记录写回列表或磁盘；保留历史文件损坏/缺失时回退内存、跨进程文件锁 + 唯一临时文件原子重命名、最近 500 条上限，以及 `syncFromDisk` 首次只同步基线的语义。
- **自动打开漏触发与重复连接**：直接 adb 设备操作、插件失败动作与无线连接/配对成功原先不会触发或可能重复触发；现按上述边界补齐，并按设备去重、阻止同一设备并发连接。

### Changed

- `package.json` 版本由 `0.7.3` 升至 `0.7.4`；`lib/client.bundle.js` 已包含本轮自动打开与历史面板/工具栏改动，并通过 `build:check`。
- 中英文 `README.md` / `README.en.md` 与 `docs/skill.md` 同步安装版本、自动打开触发范围、操作历史面板/跨进程清除、工具栏分组与验证边界；`skills/easy-control-phone/SKILL.md` 的调用方式、动作清单与参数未变。

### Limits

- 不保证独立终端、脚本或其他程序直接运行的 adb 触发自动打开或写入历史；DSH 工具中脚本内部调用、变量拼接等间接 adb 同样不保证。
- 本版本未做真实浏览器页面或虚拟 DSH 端到端（E2E）验证；历史面板拖拽/键盘调高、折叠持久化、清除二次确认与失败提示、工具栏分组布局仅有源码静态检查、离线控制器/对象测试与打包核验，尚未在真实页面点击验证。真实 web profile 未部署 `0.7.4`，真实操作历史未改动。

### Verification

- `node --check lib/client.bundle.js` 退出码 0；`npm run check`（含 `build:check`）退出码 0。
- `npm test` 退出码 0：18 个 node:test 脚本共 103 项 `✔` 全部通过、0 失败（`ios-presenter` 10、`ios-video` 6、`ios-audio` 5、`ios-wireless-host` 2、`wireless-disconnect` 9、`ios-runtime` 3、`android-direct` 2、`android-crop` 2、`quality-original` 3、`skill-package` 6、`host-plugin` 4、`history-autoopen` 9、`clear-reverse` 2、`adb-bundled` 4、`history-coverage` 15、`history-client` 7、`history-clear` 7、`history-ui` 7）；`scripts/phone-actions.test.mjs` 为自定义断言脚本，输出 `33 passed, 0 failed`；合计 19 个脚本 136 项检查通过、0 失败。
- `npm pack --pack-destination dist` 生成 `dist/easy-control-phone-0.7.4.tgz`，包内 `package.json` 版本为 `0.7.4`，含内置三平台 platform-tools、新客户端 bundle（含 `dpm-history` 历史面板与自动打开标记）与更新后的文档；旧版 `dist/*.tgz`（含 `0.7.3`）保留未动。
## [0.7.3] - 2026-12-24

### Added

- **操作历史覆盖所有入口**：除 `easy-control-phone` skill/CLI 动作外，新增 DSH `tools/execute` 钩子识别 `pwsh`/`bash`/`terminal_send`（含 PTC 内层调用）中直接运行的 `adb` 命令；记录插件内部实际执行的 adb 命令（归并到高级操作的 `commands`，状态页周期性探测不逐次写入）；记录投屏画面点击/长按/滑动/滚轮/键盘输入、工具栏 Home/返回/最近任务/音量/电源/旋转/通知/控制中心，以及界面连接、断开、无线连接、转无线、配对与断开无线调试。
- 历史记录新增 `source`（插件/ADB/投屏手动）、`category`（设备操作/只读/连接管理）、脱敏 `summary`、`commands` 与 `pending` 字段；支持按来源/类别筛选与搜索摘要、内部命令。
- 新增 `scripts/history-coverage.test.mjs`（10 项）与 `scripts/history-client.test.mjs`（5 项），并在 `scripts/phone-actions.test.mjs` 增加 1 项动作层历史断言、在 `scripts/host-plugin.test.mjs` 增加手动操作/连接断开路由历史断言。

### Changed

- 脱敏摘要保留动作/子命令、设备、坐标、按键等定位信息；输入文本只记字符数，文件路径只留文件名，URL 与 settings 写入值也脱敏，摘要上限 240 字符；连续键入合并为一条，文本只在批量上报时记长度。
- 历史存储改用跨进程文件锁 + 唯一临时文件原子重命名，记录写入前在锁内重新读取最新文件；保留最近 500 条并按时间倒序。新增历史接口支持 `source`、`category` 查询；新增 `POST /easy-control-phone/api/history/manual`（受控手动动作，仅本机同源）。
- 直接 adb 结果按退出码/超时/工具错误如实记为成功或失败；后台任务与未结束的终端命令标记 `pending`，界面显示「后台运行中」。钩子只观察不改变工具参数、执行或结果。
- 动作层记录来源 `plugin`、只读动作类别 `readonly` 及脱敏摘要；修复 `package.json` 中重复的 `test` 脚本键并登记新检查与测试。

### Limits

- 不经过 DSH 或插件的独立终端、脚本、其他程序直接运行的 adb 不保证记录；DSH 工具中脚本内部调用、变量拼接等间接 adb 仅作为已知边界。
- 真实 profile 的部署与只读真机验证结果见本轮交付说明；未验证范围不写成通过。

## [0.7.1] - 2026-12-24

### Added

- **三平台内置官方 ADB**：`tools/platform-tools/` 随包提供 Windows x64 的 `windows/adb.exe` 与 `AdbWinApi.dll`、`AdbWinUsbApi.dll`，macOS x64/arm64 通用 `macos/adb`，以及 Linux x64 的 `linux/adb`；附官方 `NOTICE.txt` 与 SHA-256 来源记录（`THIRD-PARTY.md`）。`scripts/fetch-tools.mjs` 只校验内置 adb 并按需拉取 scrcpy-server。
- 新增 `scripts/adb-bundled.test.mjs`（4 项）：内置二进制存在、平台/架构提示、provider 在 `PATH` 为空且 `adbPath`/`ADB_PATH` 指向不存在路径时仍只运行内置 adb、provider 保留 `getSettings` 闭包。

### Changed

- 插件启动和所有 adb 调用固定使用随包内置副本（Android provider 与手机操作动作共用同一实例）；不再读取 `adbPath`、`ADB_PATH`，不再探测或回退系统 `PATH`，也不再在首次使用时联网下载 platform-tools。`adbPath` 配置字段与独立运行的 `ADB_PATH` 仅为旧配置接受而保留/忽略。
- 内置 ADB 仅支持 Windows x64、macOS x64/arm64、Linux x64；不支持的系统或架构在状态、设备发现与操作错误中明确提示。Windows `adb.exe` 为官方 32 位构建，在 Windows x64 上验证。
- ADB 准备/不可用错误文案更新为“内置 ADB 正在初始化 / 插件始终使用随包内置 ADB”，不再提示配置 `adbPath` 或执行 `fetch:tools`；`test/live-hardware-smoke.mjs` 不再读取 `ADB_PATH`。

### Fixed

- **操作历史读取失败**：`lib/client.js` 的 `loadHistory` 调用了未声明的 `setHistoryEnabled`，每次拉取 `/api/history` 成功拿到数据后抛 `ReferenceError`，被 catch 显示在历史面板并导致列表不渲染。现补充 `const [historyEnabled, setHistoryEnabled] = useState(true)`，行数/启用状态正常更新，历史面板在轮询后显示记录。
- **自动打开在手机页签内失效**：`shouldAutoOpenForEvent` 原先在“侧栏已展开且当前位于手机页签”时直接返回 false；当手机页签未连接设备（或聚焦另一设备）时，AI 操作不会触发补连接/投屏。现在事件继续派发，由 `PhonePanel` 对目标设备补连接或 `focusDevice`；侧栏已在手机页签时不重复 `openTab`，同一设备已聚焦时不重复切换。设置文案同步说明。
- 修正 `createAndroidProvider` 改为内置 adb 时误删 `getSettings` 参数导致连接阶段 `getSettings is not defined` 的回归（虚拟端到端发现），并加静态回归断言。

### Compatibility

- 旧配置中的 `adbPath` 仍能被 schema 接受但不生效；`ADB_PATH` 不再进入独立运行设置；原有投屏、原画挡位、手机动作参数/结果结构、`/easy-control-phone/api/*` 路由保持不变。

### Verification

- `npm run check`（含 `build:check`）通过；`npm test` 15 个脚本 98 项全部通过（`history-autoopen` 8 项、`adb-bundled` 4 项、`phone-actions` 32 项均已更新旧文案断言）；`node --test test/session-manager.test.mjs` 12/12。
- 加载 0.7.1 tgz 的虚拟 DSH + 无头 Edge 端到端：真实只读 `screenshot --device android:9429a549` 触发后侧栏从收起自动展开、手机页签显示 `2211133C · 已连接` 与 10–12 fps；断开后保持手机页签再次触发自动重连并恢复 12 fps；历史面板由 `操作历史（1）` 轮询刷新为 `操作历史（2）`，两条截屏按时间倒序显示，无 `setHistoryEnabled` / `getSettings` 报错。
- `npm pack` 产物 57 文件、约 19.9 MB（未压缩约 43.7 MB），包含三平台内置 adb；DLL、NOTICE、二进制哈希见 `THIRD-PARTY.md`。macOS/Linux 仅做来源与架构核验，未在对应系统运行验证；真实 profile 未部署 0.7.1。
## [0.7.0] - 2026-12-23

### Added

- **手机操作 skill 包 `easy-control-phone`**：新增 `skills/easy-control-phone/SKILL.md` 与 `skills/easy-control-phone/scripts/easy-control-phone.mjs`，通过 `lib/skill-provider.js` 注册到 DSH skill provider。模型在用户提出“操作手机”类请求时自动加载该 skill，并通过自带 CLI 调用 18 个手机动作；不再依赖外部工具协议或额外开关。
- **手机动作层与 CLI**：`lib/phone/actions.js` 保留原有 18 项手机操作、参数校验、多设备路由、路径白名单与平台分支；`lib/phone/runtime.js` 提供独立运行时，`lib/phone/cli.js` 提供 `easy-control-phone <action> [--key value ...]` / `--json` 调用方式，输出单行 JSON。
- **投屏“原画”挡位**：客户端画质下拉新增 `原画`（`maxSize=0`，不传 scrcpy `max_size`，使用设备原生分辨率不缩放）；Android provider 对原画使用至少 20 Mbps 视频码率（`ORIGINAL_VIDEO_BIT_RATE`，若 `videoBitRate` 配置更高则保留更高值）。`/connect` 允许 `maxSize=0` 原画哨兵，其余挡位仍按旧的 240..2048 范围与配置码率处理；切换原画与其他挡位一样只重连当前设备，不影响其他设备。
- **操作手机时自动打开侧栏并投屏**：`autoOpenScreenOnAction`（默认关闭，volatile 可热更新）开启后，15 个主动手机动作在目标解析成功时写入 `operation-start`，宿主每秒轮询事件日志并经 SSE 推送到前端；前端仅在侧栏未展开在手机页签时打开手机页签并连接、聚焦目标设备，不抢焦点。
- **手机页签操作历史**：手机页签底部新增操作历史，记录时间、设备、动作与状态，支持按手机与操作类型筛选及文本搜索；历史只保存最近 500 条元数据，不保存输入文本、文件路径或内容。

### Fixed

- **并发/异常退出后 scrcpy reverse 残留**：`clearReverse` 仅移除本地端口已停止监听（连接被拒绝）的 `localabstract:scrcpy_*` 转发，保留仍存活的其他转发，避免自动打开投屏或新 CLI 会话误删正在使用的 scrcpy 转发（`scripts/clear-reverse.test.mjs` 覆盖）。
- **投屏一段时间后画面被裁切**：移除 `lib/engine.js` 中按像素内容猜黑边的 `detectCrop` 逻辑。此前每个关键帧都会把 `cropDirty` 置位，若关键帧恰好是深色/黑底画面，正常全屏内容会被误判为黑边并裁成局部区域；现在始终按解码帧完整显示尺寸绘制。另保留画布 backing 的 16px 量化，但把 `renderScale` 改为按实际 backing 取可完整容纳的最大比例（`min(backingW/width, backingH/height)`），避免量化向下取整时缩放后的画面被画布边缘裁掉。

### Removed

- 移除旧外部工具协议实现目录、协议与工具测试、相关配置字段、旧可执行入口与旧协议文档。
- 宿主插件配置只保留投屏相关字段与 `autoOpenScreenOnAction` 开关；手机操作 CLI 使用 `ADB_PATH`、`EASY_CONTROL_PHONE_ALLOWED_PATHS`、`EASY_CONTROL_PHONE_OUTPUT_DIR` 环境变量。

### Compatibility

- 原有 `/easy-control-phone/api/*`（含 `/status`、`/connect`、`/disconnect`、`/activate`、`/select`、`/control`、`/adb/*`、`/stream` 及 worklet/engine 资源）、旧兼容别名、客户端界面与旧配置默认值保持兼容；原画挡位与裁切修复保留。
- 手机操作能力保持 18 项：`list-devices`、`select-device`、`get-device-state`、`tap`、`long-press`、`swipe`、`screenshot`、`press-key`、`screen-on`、`screen-off`、`unlock`、`record-screen`、`install-app`、`uninstall-app`、`notification-panel`、`input-text`、`push-file`、`pull-file`。

### Verification

- `npm run check`（含 `build:check`）通过；`npm test` 全部通过（14 个脚本共 93 项：原有 7 脚本 37 项、`android-crop` 2、`quality-original` 3、`phone-actions` 32、`skill-package` 6、`host-plugin` 4、`history-autoopen` 7、`clear-reverse` 2）；`node --test test/session-manager.test.mjs` 12/12。
- 真实 web profile 已重载并自动注入 `easy-control-phone` skill；模型实际加载该 skill 并通过 CLI 对真实设备完成只读 `list-devices` 与 `get-device-state`（`ok:true`，1080×2400，前台应用 `easy-control-phone.shy.top`）。
- 裁切回归测试 `scripts/android-crop.test.mjs` 在修复前稳定失败（深色关键帧被 9 参数裁剪绘制、390px 视口 backing 宽仅 384px），修复后 2/2 通过；`scripts/quality-original.test.mjs` 覆盖原画 `maxSize=0`、20 Mbps 码率下限、更高配置码率保留、其他挡位不变与客户端原画选项。

## [0.6.0] - 2026-12-17

历史版本：曾提供外部工具协议服务；相关实现、测试、配置与文档已在 `0.7.0` 中移除。

## [0.5.0] - 2026-12-16

### Fixed

- **卸载旧插件后无法独立加载**：`0.4.0` 的 npm 包名已更新，但 `cordis.patch.yml` 仍插入上游旧包名，宿主导出 `name` 与客户端 bundle id 也仍旧，DSH 会尝试导入不存在的包；现已把安装、加载与界面注册标识统一。
- **与旧插件共存发生冲突**：旧插件和新插件曾争用同一 Cordis 条目、客户端模块、页签、CSS id、API 路由与 Worklet/Worker 路径，后加载者会报 `duplicate exact route` 或被覆盖。新插件现使用独立命名空间，两包可同时安装、分别连接设备并各自列出自己的会话。

### Changed

- `package.json` 升至 `0.5.0`；`cordis.patch.yml` 的 `id`/`name`、`lib/index.js` 导出的 `name`、`lib/client.js` 的 `__ModuleLoader__` id 与页签 id/kind/CSS id 全部使用 `easy-control-phone`。
- 宿主规范路径迁移到 `/easy-control-phone/api`、`/easy-control-phone/audio-worklet.js` 与 `/easy-control-phone/engine-worker.js`，客户端同步使用新路径。
- 当时曾为上游旧路由保留兼容别名（`0.8.0` 已全部移除）。

### Compatibility

- 当时保留了部分上游存储键、环境变量、远端 jar 与缓存路径；这些内部标识已在 `0.8.0` 全部改为 `easy-control-phone` 前缀。
- `easy-control-phone` 不声明或自动安装上游旧插件；旧插件配置、单设备流程、`tabId` 清理与多设备接口语义不变。
- 旧路径别名已在 `0.8.0` 移除；新客户端与外部调用方只使用 `/easy-control-phone/api`。

### Verification

- 隔离 `DSH_HOME` 复现 `0.4.0` 单装失败，并验证修复后的 `0.5.0` 单装可启动、规范接口与旧路由别名均返回 `200`。
- 在同一隔离 profile 同时安装上游旧插件与新版：双插件均加载无告警；经新、旧插件分别连接一台真机，两个 `/status` 各自只看到对应会话；卸载旧包重启后新版仍正常连接与断开。
- `node --test test/session-manager.test.mjs`：12 项通过；`npm run check`（含 `build:check`）通过；`npm test`：37 项通过。

## [0.4.0] - 2026-12-16

### Changed

- **仓库与发行包历史更名**：GitHub 仓库与 npm 包在此期间改为现在沿用的仓库/包名，保留 fork 关系、提交历史、`v0.3.0` tag 与 Release；仓库、主页、issue 与安装说明全部指向新名称。
- **产品描述更新**：GitHub About/主题、包描述、中英文 README、页头与架构 SVG、iOS bridge 与运行时说明统一使用 `easy-control-phone`，并明确说明多设备并行投屏、焦点切换不中断、可手动调整并持久化的窗口。

### Compatibility

- 该版本曾为兼容而保留部分上游内部标识（旧路由、存储键、环境变量与 jar 路径）；这些内部标识已在 `0.8.0` 全部改为新名，第三方 iOS 运行时包名继续保留。
- 多设备会话独立性、单设备「先连接、再断开」流程与旧客户端仅带 `tabId` 的语义均与 `0.3.0` 相同，无新增依赖。

### Verification

- `node --test test/session-manager.test.mjs`：12 项通过。
- `npm run check`（含 `build:check`）：通过，`client.bundle.js` 与更新后的源码一致。
- `npm test`：上游既有 37 项回归测试全部通过。

## [0.3.0] - 2026-12-16

### Added

- **多设备并行投屏会话**：以 `platform:serial` 为设备标识，每台 Android / iPhone 独立维护 target、视频/音频/元数据订阅、连接任务、无线恢复与 USB 监听。可同时连接两台及以上设备，每台设备在独立卡片中持续刷新，可单独连接、单独断开。
- **焦点切换不中断会话**：通过「当前操作」切换条、点击卡片或显式 `POST /activate`（别名 `/select`）只切换当前显示与输入焦点，不重建 Worker、不重新连接或停止其他设备的投屏会话。
- **输入严格作用于焦点设备**：键盘、工具栏、音频重建与触控抬起只路由到当前设备；非焦点设备自动静音但保持出帧，跨设备切换前的残留抬起不会误发给新设备。
- **每台设备卡片可手动调整窗口尺寸**：拖动卡片右下角手柄独立调整宽高，支持方向键微调（`Shift` 加速）与无障碍按钮操作；双击手柄、`Enter` / `Home` 或标题栏恢复按钮回到默认自适应布局。
- **窗口尺寸持久化**：每台设备的自定义尺寸按 `deviceId` 保存在浏览器 `localStorage`，刷新或重连后恢复；断开单台设备不影响其他设备的尺寸与画面。
- **新增开放接口**：`GET /status` 增加 `activeId` 与完整的 `sessions` 数组；`/stream`、`/control`、`/disconnect` 支持显式 `deviceId`，可对单台设备独立操作。

### Changed

- 宿主会话管理改为按设备隔离的会话中心；单设备故障、无线异常或手动断开仅清理对应设备，焦点设备断开时自动回退到仍在运行的设备，插件卸载时统一清理所有会话与订阅。
- 多设备面板从单实例升级为多卡片网格；设备卡片缩窄时自动收起次要状态信息，保留设备名称、操作标记与按钮。
- 投屏窗口调整只改变当前设备卡片的显示尺寸和视频排版，不重启视频引擎或会话。

### Compatibility

- 保留原单设备「连接 → 断开」流程与原有 `/status.session`、`autoConnecting`、`recoveryTarget` 字段语义。
- 旧客户端请求不带 `deviceId` 时继续作用于当前焦点会话；仅携带 `tabId` 的 `/disconnect` 只清理该页签建立的会话。
- 会话中心内联在宿主入口中，上游既有隔离 VM 回归测试（含无线断开、恢复取消、`tabId` 清理）无需改动即可通过。
- 合入自 `v0.2.4` 之后的官方 `main` 文档基线（`ecbb61c`），未引入新依赖。

### Verification

- `node --test test/session-manager.test.mjs`：12 项通过。
- `npm run check`（含 `build:check`）：通过。
- `npm test`：上游既有 37 项回归测试全部通过。

[0.9.0]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.9.0
[0.8.1]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.8.1
[0.4.0]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.4.0
[0.3.0]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.3.0
[0.5.0]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.5.0
[0.7.0]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.7.0
[0.6.0]: https://github.com/shy786484/Easy-Control-Phone/releases/tag/v0.6.0
