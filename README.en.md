<p align="center">
  <img src="./assets/readme/hero-en.svg" width="100%" alt="Easy-Control-Phone (易控): Mirror and control multiple Android and iPhone devices inside the DSH right sidebar with independent focus, resizable persistent windows, real-time video and 48 kHz stereo audio">
</p>

# Easy-Control-Phone (易控)

<p align="center">
  <strong>English</strong> · <a href="./README.md">中文</a> &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="https://github.com/shy786484/Easy-Control-Phone/actions/workflows/ci.yml"><img src="https://github.com/shy786484/Easy-Control-Phone/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
</p>

Reply to messages, check notifications, or watch videos without picking up your phone while working in DSH. Once installed, this plugin adds a "手机" (Phone) tab to the DSH right sidebar that streams live video and audio from Android or iPhone devices and lets you drive them with your desktop mouse and keyboard.

**Easy-Control-Phone (易控)** is an independently enhanced edition of [`liyuhan7/dsh-phone-mirror`](https://github.com/liyuhan7/dsh-phone-mirror), adding concurrent multi-device sessions, focus switching without interruption, resizable persistent mirror windows, a phone-operation skill, auto-open mirroring during operations, and operation history. Its npm package name and runtime identifier are `easy-control-phone`; the GitHub repository and local directory are named `Easy-Control-Phone`.

<p align="center">
  <img src="./docs/example.png" width="100%" alt="An example of the live phone mirror in the DSH Desktop right sidebar: DSH chat on the left, mirror video, status bar and hardware toolbar on the right">
</p>

## How it works

<p align="center">
  <img src="./assets/readme/architecture-en.svg" width="100%" alt="easy-control-phone architecture: Android over scrcpy 5.0.1 and ADB tunnel, iOS 27+ over CoreDevice and a local Python sidecar, both feeding the DSH sidebar Worker decoder and AudioWorklet playback">
</p>

Android and iOS use independent pipelines; no jailbreak or extra app is required on the phone:

| Aspect | Android | iPhone / iPad (iOS 27+) |
| --- | --- | --- |
| Transport & control | `scrcpy 5.0.1` + browser WebCodecs | CoreDevice `DisplayService` + tunnel HID control |
| Video & audio | H.264 + Opus 48 kHz stereo (audio needs Android 11+) | HEVC `hvcC` + AAC-ELD 48 kHz stereo (native resolution) |
| Fallback & runtime | falls back to polling `adb screencap` screenshots when scrcpy fails | audio/video, touch and wheel go through the local Python sidecar |
| Wireless | `adb tcpip 5555` over USB; Android 11+ wireless-debugging pairing | RemotePairing over USB with a learned address, or manual IPv4 connection |

Both pipelines share the sidebar session and media layers. Collapsing the sidebar or switching to another tab pauses media transport while keeping the device connection; switching back resumes from a live keyframe. Switching DSH conversations keeps the current Phone tab connected; the device session is released only when the last Phone tab closes. Media parsing and decoding run in a Worker thread, and audio plays through an AudioWorklet ring buffer, falling back to silent mode on unsupported devices.

## Requirements

| Item | Requirement |
| --- | --- |
| DSH | `0.2.0-rc.1` through `0.4.x`, including published prereleases (see `engines.dsh` in `package.json`) |
| Node.js | 20+ (local builds/development only; adb ships with the plugin) |
| Desktop OS | Built-in ADB supports Windows x64, macOS x64/arm64 and Linux x64; other platforms/architectures get an explicit unsupported message; iOS requires a working local `usbmuxd` |
| Android device | USB debugging enabled and authorized (per-brand steps: [docs/debugging.md](docs/debugging.md), Chinese); audio forwarding requires Android 11+ |
| iPhone / iPad | **iOS 27+** with Developer Mode enabled; Windows needs Apple Devices or iTunes. The iOS runtime ships with the plugin, no manual Python install |

## Install & Quick Start

### 1. Install the plugin

```bash
# Install the current 0.8.0 from this repository (no dedicated release tag yet)
dsh plugin --profile <profile> add "github:shy786484/Easy-Control-Phone"
```

Starting with `0.8.0`, the plugin is branded **Easy-Control-Phone (易控)**: the npm package name and runtime identifier are `easy-control-phone`, the Chinese display name is 「易控」, and the English name is `Easy-Control-Phone`. The former plugin identifiers, CLI/skill names, API paths, storage keys, compatibility routes, environment variables and cache directories have been removed; real history/screenshot data moved to `$DSH_HOME/tmp/easy-control-phone`. Only upstream attribution (liyuhan7/dsh-phone-mirror) and the third-party iOS runtime package/download filename that cannot be renamed are retained; see [THIRD-PARTY.md](THIRD-PARTY.md).

- **Android**: `adb` and its DLLs ship inside the plugin at `tools/platform-tools/`; plugin startup and every adb call use that copy strictly. `adbPath`, `ADB_PATH` and the system `PATH` cannot override it (`adbPath` remains accepted only as an ignored legacy field).
- **Platform/architecture limits**: bundled official platform-tools are Windows (`windows/adb.exe`, verified on Windows x64), macOS universal (`macos/adb`, x64/arm64) and Linux x64 (`linux/adb`). Unsupported systems (e.g. FreeBSD) or architectures (e.g. Linux ARM64) get a clear unsupported message in status/errors and never fall back to an external adb.
- **iOS**: the Windows x64 runtime (embedded Python + `pymobiledevice3` + `PyAV`, ~100 MB zipped) installs as an optional dependency; if missing, the first connection downloads it from the upstream `liyuhan7/dsh-phone-mirror` `ios-runtime-v1` release into `easy-control-phone-ios-runtime/` under the DSH data directory, falling back to local Python 3.11+ only when both are unavailable.

### 2. Connect Android

1. Open Developer options → USB debugging on the phone, connect USB, and accept the prompt with "Always allow".
2. In DSH's right sidebar click "+" to add the "手机" tab, pick "安卓", choose your device and click "连接".
3. For wireless use, keep USB connected and click "转无线": the plugin reads the phone's WLAN address, switches to `adb tcpip 5555` and reconnects. Android 11+ can also use "配对" with a wireless-debugging address and 6-digit code.

### 3. Connect iPhone / iPad

1. Open Settings → Privacy & Security → Developer Mode on the phone and confirm the reboot.
2. Connect USB, unlock the phone, tap "Trust" on the prompt and enter the passcode.
3. In the "手机" tab switch the platform to "iOS", select `iPhone` and click "连接". The first connection prepares the runtime and mounts the Developer Disk Image; keep the phone unlocked throughout.
4. Wireless: keep USB connected and click "转无线", wait until the wireless address is verified, unplug, then select `iPhone (Wi-Fi)` and connect; or click "手填地址" to enter an IPv4 address directly; a 5 GHz personal hotspot also works. See [docs/ios.md](docs/ios.md) for the full guide and troubleshooting.

Once connected, live video appears with a status line of `device · resolution · live fps` (for example `iPhone · 1290×2796 · 60fps`).

## Using the Panel

- **Multiple devices at once**: connect several Android / iPhone devices; each keeps an independently refreshing card. Clicking a card or the top "当前操作" strip only moves display and input focus without rebuilding or interrupting any device's session. The "断开" button on a card ends only that device.
- **Resize mirror windows**: drag the striped grip at the bottom-right of a card to resize that device only (`260–1600 × 220–1600 px`); arrow keys nudge by `20 px`, `Shift`-arrow by `80 px`. Double-click the grip, press `Enter` / `Home`, or use the reset button in the card header to restore the automatic layout. Sizes are stored per device in `localStorage` and survive refreshes and reconnects.
- **Video and touch**: click, long-press, drag and mouse wheel act on the focused phone. If video turns black or stalls, "重建画面" requests a fresh keyframe; "全屏 / 退出全屏" toggles fullscreen.
- **Keyboard**: click the video to capture input. On Android, ASCII is injected per key, Chinese text is pasted through the clipboard, and `Esc` releases focus. On iOS, switch your desktop IME to English and type pinyin; the phone's IME composes with candidates shown on the phone screen (not on the desktop), `Esc` is forwarded to the phone, `Ctrl+Space` switches input methods, and rotating the phone returns its on-screen keyboard.
- **Toolbar and audio**: the bottom function buttons share one compact, content-sized adaptive flex flow — natural widths first; a wide sidebar (about 760–800px inner width) fits all 12 buttons on one row on both Android and iOS, medium widths (about 381–403px) wrap to a balanced two-row layout (6+6 at 381–391px), and narrow sidebars (about 300–325px and below) wrap automatically to three rows of 5+5+2 without horizontal overflow, overlap or clipped labels (these row counts come from offline headless-Edge width measurement of the same CSS/button DOM; a real-page recheck after this adjustment is still pending). Fixed three-column equal-width stretching is gone: buttons stay compact at 30px high with tight spacing (4px horizontal padding, 3px icon–text gap, 3px column gap, plus a 5px group-end margin for 8px between groups), leftover row width is shared only up to a bounded maximum (104px), and a sparse last row cannot stretch into giant buttons; connection management is the last group, so its last button no longer reserves an invisible extra right margin. The order stays navigation (Back / Home / Recents) → quick/system keys (Vol- / Vol+ / Fullscreen / Power / Rotate / Notifications; iOS uses its actual items including Control Center and the dynamic Rotate label) → connection management (switch to wireless, pair or enter a manual address, disconnect), with extra spacing between groups. The Pair / Manual address forms still open as their own independent full-width blocks outside the button flow. Android offers Back, Home, Recents, Vol-, Vol+, Power, Rotate, Notifications and Fullscreen; iOS offers Home, Recents, Vol-, Vol+, Power, Rotate, Notifications, Control Center and Fullscreen; every button keeps its function, disabled conditions, title, icon and label, and no button is hidden. The speaker button toggles playback mute and is greyed out when there is no audio stream or decoder; if sound drops after opening a game, "重建音频" reconnects only the audio stream.
- **Quality presets**: Smooth `720` / Standard `1080` / HD `1600` / **Original**, Android only; iOS always streams at native resolution. **Original** uses the device's native resolution (no scrcpy `max_size`, no downscaling) with at least a `20 Mbps` bitrate (higher configured `videoBitRate` is preserved); switching presets reconnects only the current device.
- **Wireless management**: dropped iOS wireless sessions reconnect automatically within 90 seconds. The bottom "断开连接" button stops wireless mirroring and removes the wireless entry while keeping pairing records.

## Phone-operation skill (easy-control-phone)

The plugin registers `easy-control-phone` through the DSH skill provider. When the user asks to operate a phone, the model automatically loads the skill and uses its bundled CLI against connected Android phones or iPhones; no external client or extra switch is needed.

- Skill file: `skills/easy-control-phone/SKILL.md`; CLI script: `skills/easy-control-phone/scripts/easy-control-phone.mjs`.
- After loading the skill, run `node <resource-dir>/scripts/easy-control-phone.mjs <action> [--key value ...]` or `node <resource-dir>/scripts/easy-control-phone.mjs <action> --json '{"key":"value"}'`.
- Each call prints one JSON line: success `{ok:true,action,device?,data,warnings?}`; failure `{ok:false,action,error:{code,message,details?,retryable}}`.
- `node <resource-dir>/scripts/easy-control-phone.mjs --help` lists actions; `<action> --help` shows parameters.

| Group | 18 actions |
| --- | --- |
| Devices and selection | `list-devices`, `select-device`, `get-device-state` |
| Touch and keys | `tap`, `long-press`, `swipe`, `press-key` |
| Screen and capture | `screenshot`, `screen-on`, `screen-off`, `unlock`, `record-screen` |
| Apps and panels | `install-app`, `uninstall-app`, `notification-panel` |
| Text and files | `input-text`, `push-file`, `pull-file` |

- **Multi-device**: `--device` accepts a full `deviceId` (such as `android:9429a549`) or a `serial`; passing it explicitly never changes the default focus. When omitted, the default focus or the only available device is used; several available devices with no default focus return `DEVICE_AMBIGUOUS`. Only `select-device` changes the default device and input focus.
- **Error codes**: `INVALID_PARAMS`, `PATH_NOT_ALLOWED`, `FILE_NOT_FOUND`, `FILE_IO_ERROR`, `DEVICE_NOT_FOUND`, `DEVICE_AMBIGUOUS`, `DEVICE_OFFLINE`, `ADB_UNAVAILABLE`, `SESSION_ERROR`, `NOT_SUPPORTED`, `UNLOCK_REQUIRES_USER`, `COMMAND_FAILED`, `TIMEOUT`, `INTERNAL_ERROR`; only `DEVICE_OFFLINE`, `ADB_UNAVAILABLE`, `SESSION_ERROR` and `TIMEOUT` are marked retryable.
- **Paths and platforms**: local paths must stay inside allowed roots; the default managed output directory is `$DSH_HOME/tmp/easy-control-phone`, `EASY_CONTROL_PHONE_OUTPUT_DIR` overrides it, and `EASY_CONTROL_PHONE_ALLOWED_PATHS` adds allowed roots (separated by the system path separator). APKs ≤1 GiB, uploads ≤2 GiB; APKs must end in `.apk`, explicit screenshot paths in `.png`, recordings in `.mp4`. Android implements all 18 actions; iOS reuses the existing sidecar and supports only tap, long-press, swipe, mapped keys, opening the notification/control center, mapped ASCII text and automatic sessions; other actions return `NOT_SUPPORTED`.
- **Input and safety**: Android `input-text` prefers or ensures a scrcpy session and forces clipboard paste (overwriting the device clipboard); if scrcpy is unavailable and the text is safe ASCII it falls back to adb with an `INPUT_FALLBACK` warning, otherwise the whole call is rejected. `unlock` only dismisses a non-secure keyguard and returns `UNLOCK_REQUIRES_USER` on a secure lock screen without bypassing credentials; confirm destructive actions such as uninstalling apps, turning the screen off or overwriting files first.

## Auto-open on phone operations & operation history

### Plugin detail page switch

Open the installed **易控 (Easy-Control-Phone)** plugin detail page from the **Plugins** page; its **Settings** tab provides the **"操作手机时自动打开侧栏并投屏"** switch (Config field `autoOpenScreenOnAction`, default off, volatile and applied immediately). The switch no longer appears in DSH Settings. It can also be set under `easy-control-phone` in the profile's `cordis.patch.yml` as `autoOpenScreenOnAction: true`.

- **Off**: the switch is read live on every event; while off the host broadcasts no auto-open events and nothing opens or switches the sidebar automatically.
- **On**: triggers on active operations against a specified phone — the 15 plugin actions, non-read-only adb operations with an explicit device target run directly in DSH tools, and successful wireless connect/pairing that yields a target device. The right sidebar switches to the "手机" tab and connects that device for mirroring. If a running session already exists for the device it is only focused/selected without rebuilding; if the session is connecting, the panel just switches to that device. Repeated events for the same device are deduplicated per target, and a device that is already connecting is not connected a second time.
- **No focus steal, no dropped events**: if the sidebar is already expanded and its active tab is the Phone tab, the tab is not reopened; the target device is only connected or focused when needed (already connected and focused is a no-op). If the SSE `openTab` call fails, the connect/focus request is still dispatched.

**Trigger scope**:

- **Plugin active actions (15)**: `tap`, `long-press`, `swipe`, `screenshot`, `press-key`, `screen-on`, `screen-off`, `unlock`, `record-screen`, `install-app`, `uninstall-app`, `notification-panel`, `input-text`, `push-file`, `pull-file`. When the target resolves, `operation-start` is broadcast before execution whether the action later succeeds or fails. If target resolution fails, the event is emitted only when an explicit `device` with an `android:`/`ios:` prefix was passed. Parameter-validation failures, an unspecified device or an unresolved bare serial do not trigger. `list-devices`, `select-device` and `get-device-state` do not trigger (`select-device` changes the default device but does not auto-open).
- **adb run directly in DSH tools**: only operations aimed at an explicit device that are not read-only trigger — commands with `-s serial` whose category is `operation`, plus top-level `adb connect host:port`; the host broadcasts `operation-start` before the command actually runs (`next()`). Targetless queries such as `adb devices` / `adb version`, read-only commands (including `adb -s serial shell getprop`, `dumpsys`, `logcat`), and other connection/maintenance commands such as `tcpip`, `disconnect`, `pair`, `reverse`, `root` and `wait-for-*` do not trigger.
- **Connection-management routes**: `POST /easy-control-phone/api/adb/connect` on success, and `POST /easy-control-phone/api/adb/pair` on successful pairing that already yields a connectable wireless address. `/connect` (the client connects by itself, avoiding duplicates), `/adb/tcpip`, `/adb/disconnect`, `/disconnect`, `/activate` and `/select` do not trigger.
- **Read-only and limits**: the client rejects events with `category='readonly'`; adb run directly by standalone terminals, scripts or other programs is not guaranteed to trigger auto-open.

**Event path**: before an active operation starts, the action layer writes `operation-start` (action and target device metadata); after completion it writes `operation`. The CLI writes `$DSH_HOME/tmp/easy-control-phone/events.jsonl`; the host polls every second and pushes events over SSE `/easy-control-phone/api/events`; nothing is broadcast while the switch is off. Direct adb and connection-management routes are broadcast in memory by the host as `operation-start`, not duplicated through the event log.

### Operation history

- **Coverage**:
  - **Plugin actions**: every phone action invoked through the `easy-control-phone` skill/CLI (both successes and failures, including read-only actions that do not trigger auto-open); each record carries a redacted summary and folds the bundled adb commands executed by that operation into `commands`.
  - **adb run directly in DSH tools**: the host observes `pwsh`, `bash` and `terminal_send` commands (including PTC inner calls) through the `tools/execute` hook and records each `adb` / `adb.exe` invocation with summary, device (when `-s` is present), category and result. Read-only and connection-management commands such as `devices`, `version`, `get-state` and `start-server` are recorded and classified too. The hook only observes and never changes arguments, execution or results.
  - **Plugin-internal adb**: low-level adb commands executed by the Android provider are folded into the parent operation's `commands`, or recorded standalone when run outside one. Periodic status probes (`adb version` / `adb devices`) are not logged one by one.
  - **Manual mirror and toolbar actions**: tap, long-press, swipe, wheel scrolling, keyboard input, and Home/Back/Recents/volume/power/rotate/notifications/Control Center controls. One touch from press to release becomes one entry (tap/long-press/swipe); consecutive typing is merged into one entry that stores only the character count. UI connect, disconnect, wireless connect, tcpip, pairing and wireless disconnect record success or failure as well.
- **Redaction and fields**: time, duration, action, title, source (plugin/adb/manual), category (device operation/read-only/connection management), redacted summary, success/failure or background-running status, error code, device and optional `commands`. Summaries keep locating details such as subcommand, device, coordinates and key; typed text is reduced to a character count, file paths to basenames, URLs and settings values are redacted, and each summary is capped at 240 characters.
- **Panel height, collapse and clear**: the top of the history panel has a horizontal drag handle (`role=separator`). Drag it with mouse/touch, or focus it and use ArrowUp/ArrowDown, `PageUp`/`PageDown`, `Home`/`End` to resize the list (72–520 px, also limited by the available panel height); double-click or press `Enter`/Space to collapse or expand. When collapsed, only the title bar remains at the bottom; collapsed state and height persist in `localStorage` under `easy-control-phone:history-panel:v1` and are restored after a refresh. Clicking "清除" requires an inline second confirmation ("取消 / 确认清除", irreversible); confirming calls `DELETE /easy-control-phone/api/history` and validates the response — on success the list is cleared and the count drops to zero, on failure existing records stay and an error is shown. Clearing is serialized with the 5-second polling loop: polls are skipped while clearing, and older in-flight GET responses cannot write the old list back.
- **Display and filters**: the Phone tab's “操作历史” section lists time, source/category badges, action, summary and device; hover shows the full summary, internal commands and error code. Filter by phone, action type, source or category, and search action, device, summary, internal command or error code (case-insensitive). Manual refresh is available and the list refreshes every 5 seconds while visible.
- **Storage and concurrency**: `$DSH_HOME/tmp/easy-control-phone/history.json`; override with `EASY_CONTROL_PHONE_HISTORY_FILE`, or set `EASY_CONTROL_PHONE_HISTORY_DISABLE=1` to keep records in memory only. The history file is the single shared source of truth across processes: each read/write reloads from disk and replaces memory directly (never merging stale in-memory records), so after any process clears history, other CLI processes cannot write the old records back. Corrupt/missing files still fall back to memory; the cross-process file lock + atomic rename, the latest-500 cap and the `syncFromDisk` first-run baseline semantics are preserved; records stay in reverse chronological order without loss or duplicates. Transient lock-creation errors such as `EEXIST`/`EPERM` are retried within an 8-second budget and never fall back to writing without the lock; atomic renames retry with backoff for about 1.2 seconds and clean up failed temp files; returned records that are not yet persisted stay in memory, are merged on reload and retried on later locked access (renumbered on seq collisions); a transient read failure while holding the lock never overwrites disk with a stale snapshot; `clear` throws when it cannot acquire the lock or persist (the API returns 500 and the UI keeps the records and shows the error).
- **Endpoints**: `GET /easy-control-phone/api/history?device=&action=&source=&category=&q=&ok=&limit=&offset=`, `DELETE /easy-control-phone/api/history` (clears all history across processes), `POST /easy-control-phone/api/history/manual` (controlled mirror actions only, local same-origin requests only), `GET /easy-control-phone/api/events` (SSE) and `GET /easy-control-phone/api/config`.
- **Limits**: adb run directly by standalone terminals, scripts or other programs outside DSH and the plugin cannot be intercepted and cannot trigger auto-open or write history; within DSH tools only parseable command-line adb invocations are recognized, so calls inside scripts or assembled through variables are not guaranteed to be recorded or trigger auto-open. Completion of long-running background/terminal tasks is not tracked by the hook; such records are marked as running in the background.

## Configuration

Override defaults in the profile's `cordis.patch.yml`:

```yaml
- id: easy-control-phone
  config:
    maxSize: 1600
    maxFps: 60
    videoBitRate: 8000000
```

| Field | Default | Description |
| --- | --- | --- |
| `mode` | `auto` | Android mode: `auto` tries scrcpy and falls back to screenshots if it still fails |
| `maxSize` | `1280` | Max long-edge pixels (Android only, 0–4096), overridden by panel presets; `0` means Original (native resolution) |
| `maxFps` | `60` | Encoder FPS cap (Android only, 0–120) |
| `videoBitRate` | `8000000` | Encoder bitrate in bps (Android only) |
| `audio` | `true` | Whether to forward device audio; starts silent automatically on unsupported devices |
| `screencapIntervalMs` | `260` | Android screenshot-fallback refresh interval (ms, 80–5000) |
| `adbPath` | empty | Deprecated and ignored; kept only for reading old configs. adb always uses the bundled copy |
| `serverJar` | empty | Custom `scrcpy-server.jar` path |
| `iosWirelessHost` | empty | Manual iPhone wireless IPv4 (e.g. `10.4.53.159`), takes priority over the learned address |
| `autoOpenScreenOnAction` | `false` | When on, active AI phone operations (including non-read-only adb with an explicit device target run directly in DSH tools, and successful connect/pairing) auto-open the sidebar and connect that device; if already on the Phone tab it connects or focuses the target device, and skips redundant focus when the same device is already shown; read-only queries, targetless commands and adb run directly by standalone terminals/scripts do not trigger; volatile, editable on the installed plugin's detail page (Settings tab) |

## Verification and known limits

**Verified (measured for 0.8.1 in this round)**:

- Syntax and build: `node --check lib/client.js`, `node --check lib/client.bundle.js`, `npm run build` and `npm run check` (including `build:check`) all exited 0.
- Automated regression: full `npm test` exited 0 — 20 `node:test` scripts passed 116 cases with 0 failures (including 5 new `plugin-config-slot.test.mjs` cases covering `plugins.bundle.config` registration vs removal of settings sections, the single switch, class-method `this` binding, on/off, host rejection/error/saving/unavailable, snapshot subscription and `form.state`/`form.mutate` compatibility; existing `identity.test.mjs` 4, `history-clear` 10, `history-ui` 8, `history-autoopen` 9, `history-coverage` 15, `history-client` 7, `host-plugin` 4, etc. still pass), and `phone-actions` reported 33 passed / 0 failed — 21 scripts / 149 checks passed in total. Tests ran with `DSH_HOME` pointed at a temporary directory so they did not write real user history.
- Isolated real page interaction (DSH 0.4.0-rc.1, temporary `DSH_HOME`, temporary `probe` profile, headless Edge at 1440×1000): all 13 UI checks passed — the installed **Plugins → 易控** detail page shows `v0.8.1`, the single switch and its original description; `/easy-control-phone/api/config` starts `false`; clicking the switch shows 「已开启」 with Host config `true`; clicking again shows 「已关闭」 and restores `false`; the Settings dialog navigation only contains 「通用设置/模型/Agent 预设/远程连接」 etc., and the dialog contains no 「易控」 section or switch; the browser console had 0 error/pageerror.
- Prior compatibility loading checks (measured for 0.8.0; page interaction not rerun per version for 0.8.1): **0.2.2-rc.5, 0.3.0-rc.4, 0.3.0-rc.5 and 0.4.0-rc.1** all passed Host activation, plugin in the boot graph, HTTP 200 for `/easy-control-phone/api/config|status|history` and `/easy-control-phone/audio-worklet.js`, plugin style injection (`dpmStyles=true`) and 0 console errors; this round also confirmed all four plugin managers include the `plugins.bundle.config` slot and `configForms`.

**Compatibility fixes and limits**:

- **0.4.0-rc.1**: `0.7.5` was skipped entirely because `engines.dsh` ended at `0.4.0` (`skipping profile bundle ... incompatible`, all routes 404). Both DSH version declarations in `package.json` are now `>=0.2.0-rc.1 <0.5.0-0`. DSH checks with `semver.satisfies(..., { includePrerelease: true })`; verified that this range covers all 33 npm-published `0.2.0-rc.1`–`0.4.0-rc.1` versions (plus later 0.4.x patches, rejecting 0.5.0). React 19.3, dynamic `ui-react/ui-slots` packages and `cordis-event-options` in 0.4.0 required no plugin JS change.
- **0.2.x / 0.3.x**: 0.2.2-rc.5, 0.3.0-rc.4 and 0.3.0-rc.5 passed Host/HTTP/Client tests without JS changes. Compatibility notes: 0.2.2 has no standalone `dsh-client-ui-slots` package and ships React 18.2, so its client loader ignores unknown manifest-inject packages and uses the shared React module table; React 19 and dynamic `ui-slots` from 0.2.3-alpha.2 onward are exercised by the 0.3.0+ tests. For earlier 0.2.x/alpha runtimes, `sidebarRight.registerCloseHandler` and `sidebarRightTabs.register` now have existence guards (skip registration instead of throwing if absent). `engines.dsh` is not evaluated up to 0.2.1-alpha.3, where `peerDependencies` apply; `@deepseek-ai/cordis >=4.0.0 <5` and `@deepseek-ai/schemastery >=3.18.0 <4` cover the dependencies from 0.2.0-rc.1.
- **Not individually executed**: of the 33 published 0.2.x–0.4.x npm versions, the other 29 (early 0.2.0/0.2.1, 0.2.2-rc.1–rc.4, 0.2.3-alpha.*, 0.3.0-alpha.1/rc.1–rc.3, 0.4.0-alpha.1–3) were not downloaded and run individually; they were checked statically against the official upgrade guides (key 0.2.0-rc.1 package APIs exist) and must not be treated as dynamically verified.
- **Scope of each runtime check**: one representative isolated startup per version (Host, routes, Client page style injection and zero console errors); real phone connection/mirroring/auto-open/history interactions were not repeated on the older versions. In 0.8.1, the 0.4.0-rc.1 isolated instance additionally verified the plugin detail page config switch and Settings sections (13 UI checks), but real phone/auto-open interactions were still not executed on older versions. Full page-level feature verification remains the earlier 0.7.x virtual-DSH E2E and real-device read-only checks, which do not stand in for every older runtime.
- **Built-in ADB runtime coverage**: runtime verification covers Windows x64 only; the macOS universal and Linux x64 binaries ship with the package and their official source, architecture and bytes were checked, but they were not executed on those systems.
- **`screen-off → screen-on → unlock`**: real-device retesting is permanently frozen (historical incident: after `screen-on` the CLI child exited with `3221226505` and the device stopped at a secure lock screen, manually unlocked by the user; the cause is only a high-confidence hypothesis, unproven). Offline fake-adb replay is normal; `locked:false` only means no lock screen currently covers the display, not that no credential is set.
- **Actual volume-key effect**: `volume_up`/`volume_down`/`volume_mute` returning `delivered:true` only means the event was delivered; `STREAM_MUSIC` showed no observable change, so the real effect is unproven.
- **App install/uninstall success chain**: installing the harmless self-built probe `dev.easycontrolphone.verify` was rejected by the OEM (`INSTALL_FAILED_USER_RESTRICTED`); error paths passed, the success chain did not.
- **iOS real device**: no iPhone or usable runtime on this machine; offline fakes and unit tests only.
- **Unicode/emoji `input-text`**: not injected on a real device; offline tests only. Real-device ASCII injection once overwrote the device clipboard and the previous contents cannot be recovered.

## FAQ

<details>
<summary><strong><code>adb devices</code> is empty while the phone is plugged in</strong></summary>

Windows may have bound the USB interface to a vendor driver (such as Huawei HDB). Open Device Manager and switch the driver to "Android ADB Interface", or install Google USB Driver and reassign it.

</details>

<details>
<summary><strong><code>dsh plugin</code> cannot modify the desktop profile</strong></summary>

The desktop profile is managed by Electron. Edit that profile's `package.json` directly: add `"easy-control-phone": "link:D:/path/to/easy-control-phone"` to `dependencies`, add `"easy-control-phone"` to `dsh.profile.bundles`, then run `pnpm install`.

</details>

<details>
<summary><strong>Video works but there is no sound</strong></summary>

Check whether the speaker button is greyed out: on Android inspect `session.audio` and `session.audioCodec` at `/easy-control-phone/api/status`; on iOS greyed out means the host lacks an AAC-ELD decoder. If the button is enabled but silent, check desktop and phone volume, confirm the app does not block audio capture, or click "重建音频".

</details>

<details>
<summary><strong>iPhone wireless fails to connect or stutters on campus / enterprise Wi-Fi</strong></summary>

Campus and corporate Wi-Fi often blocks multicast or uses Proxy ARP, breaking mDNS discovery or increasing jitter. Reconnect over USB once to refresh the learned address, or use "手填地址"; for near-USB smoothness use a 5 GHz personal hotspot or a USB cable. See [docs/ios.md](docs/ios.md) (Chinese).

</details>

<details>
<summary><strong>Black screen or single-digit FPS</strong></summary>

DRM-protected video apps on Android render black over secure surfaces. When the phone screen is static the encoder emits no new frames, so a single-digit FPS readout is normal.

</details>

## Documentation & License

- [docs/ios.md](docs/ios.md): iPhone / iPad connection, wireless tips and troubleshooting (Chinese)
- [docs/debugging.md](docs/debugging.md): per-brand Android USB and wireless debugging setup (Chinese)
- [docs/skill.md](docs/skill.md): phone-operation skill layout, action parameters and boundaries (Chinese)
- [CHANGELOG.md](CHANGELOG.md): release history
- [THIRD-PARTY.md](THIRD-PARTY.md): third-party components and licenses (Chinese)

Released under the MIT License — see [LICENSE](./LICENSE).
