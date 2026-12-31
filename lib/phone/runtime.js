// 手机操作独立运行时：纯 Node 自建 ADB/iOS provider 与 SessionHub，供 skill 脚本调用，不依赖宿主入口。
import { delimiter } from 'node:path'
import { createAndroidProvider } from '../providers/android/index.js'
import { createIosProvider, queryUsbmuxDevices } from '../providers/ios/index.js'
import { SessionHub } from '../core/session-hub.js'
import { createPhoneActions } from './actions.js'
import { handleAdbCommand } from './adb-audit.js'
import { createEventLog, createHistoryStore, eventsPathFor, historyOptionsFromSettings } from './history.js'

const PROVIDER_DEFAULTS = Object.freeze({
  mode: 'auto',
  maxSize: 1280,
  maxFps: 60,
  videoBitRate: 8_000_000,
  audio: true,
  iosWirelessHost: '',
  screencapIntervalMs: 260,
  serverJar: ''
})

function envText(env, key) {
  const value = env?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

/** 把独立运行环境变量映射为与宿主同形状的 getSettings() 结果。 */
export function standaloneSettingsFromEnv(env = process.env) {
  const rawAllowed = envText(env, 'EASY_CONTROL_PHONE_ALLOWED_PATHS')
  const allowedPaths = rawAllowed.length === 0
    ? []
    : rawAllowed.split(delimiter).map((item) => item.trim()).filter((item) => item.length > 0)
  return {
    ...PROVIDER_DEFAULTS,
    // adb 始终使用随包内置副本；不再映射或接受 ADB_PATH。
    allowedPaths,
    outputDir: envText(env, 'EASY_CONTROL_PHONE_OUTPUT_DIR')
  }
}

const stderrWriter = (prefix) => (message) => {
  try {
    process.stderr.write(`[easy-control-phone] ${prefix}${message instanceof Error ? message.message : String(message)}\n`)
  } catch {}
}

/**
 * 构建独立手机操作运行时。动作调用共用同一个 hub/android/ios 实例；
 * dispose() 幂等，重复调用等待同一次清理完成。
 */
export function createPhoneRuntime({
  env = process.env,
  warn = stderrWriter('警告：'),
  log = stderrWriter(''),
  onEvent = null,
  history = null
} = {}) {
  const environment = env ?? {}
  const getSettings = () => standaloneSettingsFromEnv(environment)
  const historyOptions = historyOptionsFromSettings(getSettings(), environment)
  // 独立 CLI 进程与宿主共享事件日志：动作开始/结束事件实时通知宿主，由宿主推给前端触发自动打开投屏。
  const eventLog = createEventLog(eventsPathFor(historyOptions.filePath))
  const emitEvent = (event) => {
    if (typeof onEvent === 'function') { try { onEvent(event) } catch {} }
    eventLog.emit(event)
  }
  const historyStore = history ?? createHistoryStore(historyOptions)
  const android = createAndroidProvider({
    getSettings,
    warn,
    onAdbCommand: (info) => handleAdbCommand(historyStore, info)
  })
  const ios = createIosProvider({ getSettings, warn, log })
  const providers = { android, ios }
  const hub = new SessionHub({
    providers,
    warn,
    log,
    queryUsbmuxDevices,
    autoTimers: true
  })
  const actions = createPhoneActions({ hub, android, ios, getSettings, env: environment, onEvent: emitEvent, history: historyStore })
  let disposal = null
  const dispose = () => {
    if (!disposal) disposal = Promise.resolve().then(() => hub.dispose())
    return disposal
  }
  return { env: environment, getSettings, android, ios, hub, actions, history: historyStore, events: eventLog, dispose }
}
