// 本文件由 npm run build 生成，请修改 lib/client.js 后重新构建。
// easy-control-phone 浏览器端：右侧栏「多设备手机」面板。
// 每台已连接设备拥有独立的视频引擎、输入队列与卡片画面；宿主按 deviceId 隔离会话。
// 切换当前设备只改变焦点与工具/键盘目标，不重建、不断开任何设备的投屏会话。
/* global window, document, AudioContext, AudioWorkletNode, Worker, fetch, AbortSignal, performance, setTimeout, clearTimeout */
window.__ModuleLoader__.load({
  id: 'easy-control-phone',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')

    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const BASE = '/easy-control-phone/api'
    const STREAM_URL = `${BASE}/stream`
    const CONTROL_URL = `${BASE}/control`
    const WORKLET_URL = '/easy-control-phone/audio-worklet.js'
    const WORKER_URL = '/easy-control-phone/engine-worker.js'
    const CUSTOM_HOST_SCHEME = typeof window !== 'undefined' &&
      window.location?.protocol !== 'http:' &&
      window.location?.protocol !== 'https:'
    const AUDIO_TARGET_MS = 80
    const TAB_ID = 'easy-control-phone'
    const TAB_KIND = 'easy-control-phone'
    const BACKLOG_LIMIT = 4 * 1024 * 1024
    const WINDOW_SIZES_KEY = 'easy-control-phone:window-sizes:v1'
    const MIN_WINDOW_WIDTH = 260
    const MIN_WINDOW_HEIGHT = 220
    const MAX_WINDOW_WIDTH = Number.POSITIVE_INFINITY
    const MAX_WINDOW_HEIGHT = Number.POSITIVE_INFINITY
    const HISTORY_PAGE_SIZE = 500
    // 操作历史面板：折叠状态与列表高度持久化在独立 key；高度按像素限制在合理区间。
    const HISTORY_PANEL_KEY = 'easy-control-phone:history-panel:v1'
    const HISTORY_HEIGHT_MIN = 72
    const HISTORY_HEIGHT_MAX = Number.POSITIVE_INFINITY
    const HISTORY_HEIGHT_DEFAULT = 220
    const HISTORY_RATIO_DEFAULT = 0.38
    const HISTORY_RATIO_MIN = 0.14
    const HISTORY_RATIO_MAX = 0.82
    const CENTER_LAYOUT_KEY = 'easy-control-phone:center-layout:v1'
    const DEFAULT_CENTER_LAYOUT = { rail: 0.23, studioRail: 0.16, history: 0.25 }
    const HISTORY_HEIGHT_RESERVED = 220
    // 自动打开投屏的开关与当前画质（由 apply 层事件监听与 PhonePanel 共享）。
    const autoOpenEnabledRef = { current: false }
    // 「易控」设备与操作中心：左侧快捷入口和主面板注册由宿主配置 showLeftEntry 驱动（默认显示）。
    const CENTER_PANEL_ID = 'easy-control-phone-center'
    const CENTER_ENTRY_ORDER = 25
    const CENTER_PAGE_SIZE = 20
    const CENTER_REFRESH_MS = 15000
    const rightSidebarRef = { current: null }
    const layoutRef = { current: null }
    // 当前 apply 创建的共享工作区；槽位仍注册原组件身份，测试或独立挂载时也可显式传 workspace。
    let currentPhoneWorkspace = null
    const centerEntryState = {
      visible: null,
      listeners: new Set(),
      set(next) {
        if (typeof next !== 'boolean' || next === this.visible) return
        this.visible = next
        for (const listener of [...this.listeners]) {
          try { listener(next) } catch {}
        }
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      }
    }
    const autoOpenRequests = []
    const autoOpenListeners = new Set()
    const emitAutoOpenRequest = (request) => {
      if (autoOpenListeners.size > 0) {
        for (const listener of [...autoOpenListeners]) { try { listener(request) } catch {} }
        return
      }
      enqueueAutoOpenRequest(autoOpenRequests, request)
    }
    const subscribeAutoOpen = (listener) => {
      autoOpenListeners.add(listener)
      while (autoOpenRequests.length > 0) {
        try { listener(autoOpenRequests.shift()) } catch {}
      }
      return () => { autoOpenListeners.delete(listener) }
    }
    const AUTO_OPEN_ACTIONS = new Set([
      'tap', 'long-press', 'swipe', 'screenshot', 'press-key', 'screen-on', 'screen-off',
      'unlock', 'record-screen', 'install-app', 'uninstall-app', 'notification-panel',
      'input-text', 'push-file', 'pull-file',
      // 宿主对直接 adb 设备操作广播 action='adb'，无线连接管理成功后广播 action='adb-connect'。
      // 无线配对成功并拿到连接地址后广播 action='adb-pair'。
      'adb', 'adb-connect', 'adb-pair'
    ])

    /** 按目标设备去重入队（无监听或手机面板尚未挂载/可见时缓存）；同一设备只留最近一条，最多 10 条。 */
    function enqueueAutoOpenRequest(queue, request, limit = 10) {
      if (!request || typeof request.platform !== 'string' || typeof request.serial !== 'string' ||
          request.platform.length === 0 || request.serial.length === 0) return queue
      const index = queue.findIndex((item) => item && item.platform === request.platform && item.serial === request.serial)
      if (index >= 0) queue.splice(index, 1, request)
      else queue.push(request)
      while (queue.length > limit) queue.shift()
      return queue
    }

    /** 操作类型显示名（动作 → 中文标签）。 */
    const actionLabels = {
      'list-devices': '列出设备', 'select-device': '选择设备', 'get-device-state': '读取设备状态',
      tap: '点击', 'long-press': '长按', swipe: '滑动', screenshot: '截屏',
      'press-key': '按键', 'screen-on': '点亮屏幕', 'screen-off': '熄灭屏幕', unlock: '解锁',
      'record-screen': '录屏', 'install-app': '安装应用', 'uninstall-app': '卸载应用',
      'notification-panel': '通知面板', 'input-text': '输入文本', 'push-file': '推送文件', 'pull-file': '拉取文件',
      adb: 'ADB 命令', scroll: '滚动屏幕', 'rotate-screen': '旋转屏幕', 'control-center': '控制中心',
      connect: '连接设备', disconnect: '断开连接', 'adb-connect': 'ADB 无线连接', 'adb-tcpip': '转无线',
      'adb-pair': 'ADB 配对', 'adb-disconnect': '断开无线调试'
    }
    const actionLabelOf = (action) => actionLabels[action] || action || '未知操作'
    const sourceLabels = { plugin: '插件', adb: 'ADB', manual: '投屏手动', system: '系统' }
    const categoryLabels = { operation: '操作', readonly: '只读', connection: '连接管理' }
    const sourceLabelOf = (source) => sourceLabels[source || 'plugin'] || source || '插件'
    const categoryLabelOf = (category) => categoryLabels[category || 'operation'] || category || '操作'

    const MANUAL_KEY_LABELS = {
      3: 'Home', 4: '返回', 19: '方向上', 20: '方向下', 21: '方向左', 22: '方向右', 23: '确定',
      24: '音量+', 25: '音量-', 26: '电源', 58: '空格', 61: 'Tab', 62: '空格', 66: '回车', 67: '退格',
      82: '通知', 92: 'PageUp', 93: 'PageDown', 111: 'Esc', 112: 'Delete', 122: 'Home', 123: 'End',
      124: 'Insert', 187: '最近任务'
    }
    /** 把一条手动控制消息转换成历史摘要；触摸手势由 manualGestureSummary 聚合。 */
    const manualControlSummary = (message, size = {}) => {
      if (!message || typeof message !== 'object') return null
      const width = Number(size?.width) > 0 ? Number(size.width) : 1080
      const height = Number(size?.height) > 0 ? Number(size.height) : 1920
      const px = (value, total) => Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * total)
      switch (message.kind) {
        case 'text': {
          const len = Array.from(String(message.text ?? '')).length
          return len > 0 ? { action: 'input-text', title: '输入文本', summary: `输入文本（${len} 字符）` } : null
        }
        case 'scroll': {
          const dx = Math.round(Number(message.dx) || 0)
          const dy = Math.round(Number(message.dy) || 0)
          if (!dx && !dy) return null
          return { action: 'scroll', title: '滚动屏幕', summary: `滚动 (${px(message.x, width)}, ${px(message.y, height)}) Δ(${dx}, ${dy})` }
        }
        case 'key': {
          const code = Number(message.keycode)
          const label = MANUAL_KEY_LABELS[code] || '键'
          const mods = Number(message.metastate) ? '（含修饰键）' : ''
          return { action: 'press-key', title: '按键', summary: `按键 ${label} (${Number.isFinite(code) ? code : '?'})${mods}` }
        }
        case 'back': return { action: 'press-key', title: '按键', summary: '按键 返回' }
        case 'home': return { action: 'press-key', title: '按键', summary: '按键 Home' }
        case 'app-switcher': return { action: 'press-key', title: '按键', summary: '按键 最近任务' }
        case 'volume-up': return { action: 'press-key', title: '按键', summary: '按键 音量+' }
        case 'volume-down': return { action: 'press-key', title: '按键', summary: '按键 音量-' }
        case 'power': return { action: 'press-key', title: '按键', summary: '按键 电源' }
        case 'rotate': return { action: 'rotate-screen', title: '旋转屏幕', summary: '旋转屏幕' }
        case 'notifications': return { action: 'notification-panel', title: '通知面板', summary: '打开通知面板' }
        case 'control-center': return { action: 'control-center', title: '控制中心', summary: '打开控制中心' }
        default: return null
      }
    }
    /** 一次触摸从按下到抬起的聚合摘要：位移≥8px 记为滑动，未移动且≥500ms 记为长按，否则为点击。 */
    const manualGestureSummary = (gesture, end, { durationMs, maxDistancePx, size = {} } = {}) => {
      if (!gesture) return null
      const width = Number(size?.width) > 0 ? Number(size.width) : 1080
      const height = Number(size?.height) > 0 ? Number(size.height) : 1920
      const sx = gesture.startX ?? gesture.x ?? 0
      const sy = gesture.startY ?? gesture.y ?? 0
      const ex = end?.x ?? sx
      const ey = end?.y ?? sy
      const pxX = (value) => Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * width)
      const pxY = (value) => Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * height)
      const moved = Math.max(Number(maxDistancePx) || 0, Math.hypot((ex - sx) * width, (ey - sy) * height))
      const duration = Math.max(0, Math.round(Number(durationMs) || 0))
      if (moved >= 8) return { action: 'swipe', title: '滑动', summary: `滑动 (${pxX(sx)}, ${pxY(sy)}) → (${pxX(ex)}, ${pxY(ey)}) ${duration}ms` }
      if (duration >= 500) return { action: 'long-press', title: '长按', summary: `长按 (${pxX(ex)}, ${pxY(ey)}) ${duration}ms` }
      return { action: 'tap', title: '点击', summary: `点击 (${pxX(ex)}, ${pxY(ey)})` }
    }
    const reportManualHistory = async (deviceId, descriptor, { startedAt, finishedAt, ok, errorCode } = {}) => {
      if (!deviceId || !descriptor) return false
      try {
        const response = await fetch(`${BASE}/history/manual`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          cache: 'no-store',
          keepalive: true,
          body: JSON.stringify({
            action: descriptor.action, title: descriptor.title, summary: descriptor.summary, deviceId,
            startedAt, finishedAt, ok: ok === true, ...(ok === true ? {} : { errorCode: errorCode || 'CONTROL_REJECTED' })
          })
        })
        return response.ok
      } catch { return false }
    }

    /** 过滤历史记录：设备关键字（deviceId/serial/model）、动作类型、来源、类别、文本搜索。 */
    const filterHistory = (records, { device = '', action = '', source = '', category = '', result = '', query = '' } = {}) => {
      const deviceNeedle = String(device || '').trim().toLowerCase()
      const actionNeedle = String(action || '').trim().toLowerCase()
      const sourceNeedle = String(source || '').trim().toLowerCase()
      const categoryNeedle = String(category || '').trim().toLowerCase()
      const resultNeedle = String(result || '').trim().toLowerCase()
      const queryNeedle = String(query || '').trim().toLowerCase()
      return (Array.isArray(records) ? records : []).filter((record) => {
        if (!record || typeof record !== 'object') return false
        if (actionNeedle && actionNeedle !== 'all') {
          if (String(record.action || '').toLowerCase() !== actionNeedle && String(record.title || '').toLowerCase() !== actionNeedle) return false
        }
        if (sourceNeedle && sourceNeedle !== 'all' && String(record.source || 'plugin').toLowerCase() !== sourceNeedle) return false
        if (categoryNeedle && categoryNeedle !== 'all' && String(record.category || 'operation').toLowerCase() !== categoryNeedle) return false
        if (resultNeedle === 'failed' && record.ok !== false) return false
        if (deviceNeedle && deviceNeedle !== 'all') {
          const fields = [record.device?.deviceId, record.device?.serial, record.device?.model, record.device?.displayName, record.device?.platform]
          if (!fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(deviceNeedle))) return false
        }
        if (queryNeedle) {
          const fields = [record.action, record.title, record.summary, ...(Array.isArray(record.commands) ? record.commands : []), record.source, sourceLabelOf(record.source), record.category, categoryLabelOf(record.category), record.errorCode, record.device?.deviceId, record.device?.serial, record.device?.model, record.device?.displayName, record.device?.platform]
          if (!fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(queryNeedle))) return false
        }
        return true
      })
    }

    /** 判断事件是否需要交给客户端自动打开处理器（开启开关、主动操作且目标可解析）。 */
    const shouldAutoOpenForEvent = ({ event, enabled, isOpen, activeKind, currentSessionId }) => {
      if (!enabled) return false
      if (!event || (event.type !== 'operation' && event.type !== 'operation-start')) return false
      // 只读查询（如 adb devices/version/getprop 或插件 list/select/state）绝不能被放行抢焦点。
      if (event.category === 'readonly') return false
      if (event.type === 'operation-start') {
        if (!event.action || !AUTO_OPEN_ACTIONS.has(event.action)) return false
      } else {
        const record = event.record
        if (!record || record.ok !== true || !AUTO_OPEN_ACTIONS.has(record.action)) return false
        if (record.category === 'readonly') return false
      }
      // 侧栏已展开且当前位于手机页签时仍交给 PhonePanel：它只对目标设备补连接或聚焦，
      // 若该设备已连接且正是当前设备则不做重复动作。
      return true
    }

    /** 把历史时间格式化为本地可读时间（HH:mm:ss，跨天显示日期）。 */
    const formatHistoryTime = (time, now = Date.now()) => {
      const date = new Date(time)
      if (Number.isNaN(date.getTime())) return ''
      const sameDay = new Date(now).toDateString() === date.toDateString()
      const pad = (value) => String(value).padStart(2, '0')
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
      return sameDay ? clock : `${date.getMonth() + 1}/${date.getDate()} ${clock}`
    }

    const historySummaryOf = (record) => {
      if (!record) return ''
      const device = record.device ? (record.device.model || record.device.serial || record.device.deviceId || '') : ''
      const status = record.pending ? '后台运行中' : record.ok ? '成功' : `失败${record.errorCode ? ` · ${record.errorCode}` : ''}`
      const parts = [device, sourceLabelOf(record.source), categoryLabelOf(record.category), actionLabelOf(record.action), record.summary, ...(Array.isArray(record.commands) ? record.commands : []), status].filter(Boolean)
      return parts.join(' · ')
    }

    // 只记住选择，默认不自动连接；会话列表始终以宿主 /status 为准。
    let preferredPlatform = 'android'
    let platformTouched = false
    const preferredSerialByPlatform = { android: '', ios: '' }

    /** 把宽高规范到可用的整数像素范围；容器较窄时最大宽度以容器为准。 */
    const normalizeWindowSize = (value, maxWidth = MAX_WINDOW_WIDTH, maxHeight = MAX_WINDOW_HEIGHT) => {
      const width = Number(value?.width)
      const height = Number(value?.height)
      if (!Number.isFinite(width) || !Number.isFinite(height)) return null
      // 上限来自调用时实测的舞台/视口，不再有 1600px 的业务硬封顶；没有可用区域时保留愿望尺寸。
      const availableWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? Math.floor(maxWidth) : MAX_WINDOW_WIDTH
      const availableHeight = Number.isFinite(maxHeight) && maxHeight > 0 ? Math.floor(maxHeight) : MAX_WINDOW_HEIGHT
      const upperWidth = Number.isFinite(availableWidth) ? Math.max(MIN_WINDOW_WIDTH, availableWidth) : MAX_WINDOW_WIDTH
      const upperHeight = Number.isFinite(availableHeight) ? Math.max(MIN_WINDOW_HEIGHT, availableHeight) : MAX_WINDOW_HEIGHT
      const lowerWidth = Math.min(MIN_WINDOW_WIDTH, upperWidth)
      return {
        width: Math.round(Math.min(upperWidth, Math.max(lowerWidth, width))),
        height: Math.round(Math.min(upperHeight, Math.max(MIN_WINDOW_HEIGHT, height)))
      }
    }

    const sameWindowSize = (left, right) => Boolean(left && right &&
      left.width === right.width && left.height === right.height)

    const loadWindowSizes = () => {
      try {
        if (typeof localStorage === 'undefined') return {}
        const stored = JSON.parse(localStorage.getItem(WINDOW_SIZES_KEY) || '{}')
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {}
        const sizes = {}
        for (const [deviceId, value] of Object.entries(stored)) {
          const normalized = normalizeWindowSize(value)
          if (deviceId && normalized) sizes[deviceId] = normalized
        }
        return sizes
      } catch {
        return {}
      }
    }

    const saveWindowSizes = (sizes) => {
      try {
        if (typeof localStorage === 'undefined') return
        if (Object.keys(sizes).length === 0) localStorage.removeItem(WINDOW_SIZES_KEY)
        else localStorage.setItem(WINDOW_SIZES_KEY, JSON.stringify(sizes))
      } catch {}
    }

    /** 把历史列表高度限制在 [最小, min(硬上限, 当前面板可用上限)] 内；非法值回退默认高度。 */
    const clampHistoryHeight = (value, max = HISTORY_HEIGHT_MAX) => {
      const rawMax = Number(max)
      const upper = Number.isFinite(rawMax) && rawMax > 0
        ? Math.max(HISTORY_HEIGHT_MIN, Math.floor(rawMax))
        : null
      const numeric = typeof value === 'number' ? value : NaN
      if (!Number.isFinite(numeric)) return upper === null ? HISTORY_HEIGHT_DEFAULT : Math.min(HISTORY_HEIGHT_DEFAULT, upper)
      const rounded = Math.round(Math.max(HISTORY_HEIGHT_MIN, numeric))
      return upper === null ? rounded : Math.min(upper, rounded)
    }

    /** 依据面板可视高度计算历史列表可用的最小/最大高度，给上方投屏与底部工具栏预留空间。 */
    const historyHeightBounds = (panelHeight) => {
      const height = Number(panelHeight)
      const available = Number.isFinite(height) && height > 0
        ? Math.floor(height - HISTORY_HEIGHT_RESERVED)
        : HISTORY_HEIGHT_DEFAULT + HISTORY_HEIGHT_RESERVED
      return {
        min: HISTORY_HEIGHT_MIN,
        max: Math.max(HISTORY_HEIGHT_MIN, available)
      }
    }

    /** 拖动手柄后的高度：向上拖变大、向下拖变小，结果始终夹在 [最小, 上限] 内。 */
    const resizeHistoryHeight = (startHeight, startY, currentY, max = HISTORY_HEIGHT_MAX) => {
      const base = clampHistoryHeight(startHeight, max)
      const from = Number(startY)
      const to = Number(currentY)
      if (!Number.isFinite(from) || !Number.isFinite(to)) return base
      return clampHistoryHeight(base + (from - to), max)
    }

    /** 键盘调整高度：上下方向键/PageUp/PageDown 以 16px 为步长，Home/End 到两端。 */
    const stepHistoryHeight = (current, key, max = HISTORY_HEIGHT_MAX, step = 16) => {
      const rawMax = Number(max)
      const upper = Number.isFinite(rawMax) && rawMax > 0
        ? Math.max(HISTORY_HEIGHT_MIN, Math.floor(rawMax))
        : HISTORY_HEIGHT_DEFAULT + HISTORY_HEIGHT_RESERVED
      const base = clampHistoryHeight(current, upper)
      const size = Number.isFinite(Number(step)) && Number(step) > 0 ? Number(step) : 16
      switch (key) {
        case 'ArrowUp': return clampHistoryHeight(base + size, upper)
        case 'ArrowDown': return clampHistoryHeight(base - size, upper)
        case 'PageUp': return clampHistoryHeight(base + size * 4, upper)
        case 'PageDown': return clampHistoryHeight(base - size * 4, upper)
        case 'Home': return HISTORY_HEIGHT_MIN
        case 'End': return upper
        default: return base
      }
    }

    /** 规范化历史面板持久化状态；缺失或非法折叠标记回退为折叠，显式 true/false 原样保留。 */
    const clampRatio = (value, min, max, fallback = min) => Math.min(max, Math.max(min, typeof value === 'number' && Number.isFinite(value) ? value : fallback))
    const normalizeHistoryPanelState = (value) => {
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      const rawHeight = typeof source.height === 'number' ? source.height : NaN
      const rawRatio = typeof source.ratio === 'number' ? source.ratio : NaN
      let ratio = Number.isFinite(rawRatio) ? clampRatio(rawRatio, HISTORY_RATIO_MIN, HISTORY_RATIO_MAX) : HISTORY_RATIO_DEFAULT
      let height = null
      if (Number.isFinite(rawHeight) && rawHeight >= HISTORY_HEIGHT_MIN) {
        // v1：完整保留旧的自定义像素；旧的默认 220 当作尚未自定义，改为比例自适应。
        if (Math.abs(rawHeight - HISTORY_HEIGHT_DEFAULT) > 0.5) height = clampHistoryHeight(rawHeight)
        else if (!Number.isFinite(rawRatio)) ratio = HISTORY_RATIO_DEFAULT
      }
      return { collapsed: typeof source.collapsed === 'boolean' ? source.collapsed : true, height, ratio }
    }

    const normalizeCenterLayout = (value) => {
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      return {
        rail: clampRatio(source.rail, 0.14, 0.42, DEFAULT_CENTER_LAYOUT.rail),
        studioRail: clampRatio(source.studioRail, 0.11, 0.32, DEFAULT_CENTER_LAYOUT.studioRail),
        history: clampRatio(source.history, 0.16, 0.38, DEFAULT_CENTER_LAYOUT.history)
      }
    }
    const loadCenterLayout = () => {
      try { if (typeof localStorage === 'undefined') return normalizeCenterLayout(null); return normalizeCenterLayout(JSON.parse(localStorage.getItem(CENTER_LAYOUT_KEY) || 'null')) } catch { return normalizeCenterLayout(null) }
    }
    const saveCenterLayout = (state) => {
      try { if (typeof localStorage === 'undefined') return false; localStorage.setItem(CENTER_LAYOUT_KEY, JSON.stringify(normalizeCenterLayout(state))); return true } catch { return false }
    }

    const parseHistoryPanelState = (raw) => {
      try {
        if (!raw) return normalizeHistoryPanelState(null)
        return normalizeHistoryPanelState(JSON.parse(raw))
      } catch {
        return normalizeHistoryPanelState(null)
      }
    }
    const loadHistoryPanelState = () => {
      try {
        if (typeof localStorage === 'undefined') return normalizeHistoryPanelState(null)
        return parseHistoryPanelState(localStorage.getItem(HISTORY_PANEL_KEY))
      } catch {
        return normalizeHistoryPanelState(null)
      }
    }

    const saveHistoryPanelState = (state) => {
      try {
        if (typeof localStorage === 'undefined') return false
        localStorage.setItem(HISTORY_PANEL_KEY, JSON.stringify(normalizeHistoryPanelState(state)))
        return true
      } catch {
        return false
      }
    }

    // 历史折叠与高度只有一份共享偏好：中心、侧栏及同源其他窗口都是订阅者，不再各自持有可互相覆盖的副本。
    let historyPanelPreference = null
    let historyPanelStorageBound = false
    const historyPanelSubscribers = new Set()
    const notifyHistoryPanelPreference = (next) => {
      historyPanelPreference = next
      for (const subscriber of Array.from(historyPanelSubscribers)) {
        try { subscriber(next) } catch {}
      }
      return next
    }
    const getHistoryPanelPreference = () => {
      if (historyPanelPreference == null) historyPanelPreference = loadHistoryPanelState()
      return historyPanelPreference
    }
    const onHistoryPanelStorage = (event) => {
      if (event && event.key != null && event.key !== HISTORY_PANEL_KEY) return
      notifyHistoryPanelPreference(parseHistoryPanelState(event?.newValue ?? null))
    }
    const subscribeHistoryPanelPreference = (subscriber) => {
      if (typeof subscriber !== 'function') return () => {}
      historyPanelSubscribers.add(subscriber)
      if (!historyPanelStorageBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        historyPanelStorageBound = true
        try { window.addEventListener('storage', onHistoryPanelStorage) } catch {}
      }
      return () => { historyPanelSubscribers.delete(subscriber) }
    }
    /** 在最新共享快照上合并补丁；persist=false 仅用于拖拽/取消时的瞬时高度预览。 */
    const updateHistoryPanelPreference = (patch, { persist = true } = {}) => {
      const base = getHistoryPanelPreference()
      const delta = typeof patch === 'function' ? patch(base) : patch
      const next = normalizeHistoryPanelState({ ...base, ...(delta || {}) })
      if (delta && delta.height !== undefined) next.height = delta.height == null ? null : clampHistoryHeight(delta.height)
      notifyHistoryPanelPreference(next)
      if (persist) saveHistoryPanelState(next)
      return next
    }
    /** 订阅共享折叠偏好；挂载时重新取快照，避免渲染与 effect 之间的写入丢失。 */
    function useHistoryPanelPreference() {
      const [preference, setPreference] = useState(getHistoryPanelPreference)
      useEffect(() => {
        setPreference(getHistoryPanelPreference())
        return subscribeHistoryPanelPreference(setPreference)
      }, [])
      return preference
    }

    /**
     * 操作历史请求控制器：轮询读取与清除共用递增请求序号。
     * 清除开始即推进序号并标记 clearing，清除期间的轮询被跳过；清除成功后再推进一次序号，
     * 使清除前发出的所有旧 GET 响应（即使随后才返回）无法写回旧列表。
     * 清除失败时保留现有记录并给出错误，下一次轮询可恢复。
     */
    const createHistoryController = ({ fetchImpl, onChange, pageSize = HISTORY_PAGE_SIZE } = {}) => {
      let state = { records: [], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false }
      let seq = 0
      let clearing = false
      let pending = false
      const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (...args) => fetch(...args)
      const readJson = (response) => Promise.resolve()
        .then(() => (typeof response?.json === 'function' ? response.json() : {}))
        .catch(() => ({}))
      const emit = () => {
        try { onChange?.({ ...state }) } catch {}
      }
      const patch = (next) => {
        state = { ...state, ...next }
        emit()
      }
      const readPage = async (offset, append) => {
        const requestSeq = ++seq
        pending = true
        patch(append ? { loadingMore: true } : { loading: true })
        try {
          const response = await doFetch(`${BASE}/history?limit=${pageSize}&offset=${offset}`, { method: 'GET', cache: 'no-store' })
          const data = await readJson(response)
          if (!response.ok || data?.ok === false) throw new Error(data?.error ?? `历史读取失败（${response.status}）`)
          if (clearing || requestSeq !== seq) return false
          const incoming = Array.isArray(data.records) ? data.records : []
          const records = append ? [...state.records, ...incoming] : incoming
          const reported = Number(data.total)
          const total = Number.isFinite(reported) ? Math.max(reported, records.length) : records.length
          pending = false
          patch({ records, total, enabled: data.enabled !== false, error: '', loading: false, loadingMore: false })
          return true
        } catch (failure) {
          if (clearing || requestSeq !== seq) return false
          pending = false
          patch({ error: failure?.message ?? '历史读取失败', loading: false, loadingMore: false })
          return false
        }
      }
      // 手动刷新与自动轮询可重叠，较旧响应由序号丢弃；翻页仅在空闲时发起。
      const load = async () => {
        if (clearing) return false
        return readPage(0, false)
      }
      const loadMore = async () => {
        if (clearing || pending || state.loading || state.loadingMore || state.records.length >= state.total) return false
        return readPage(state.records.length, true)
      }
      const clear = async () => {
        if (clearing) return false
        clearing = true
        pending = false
        seq += 1
        patch({ clearing: true, error: '' })
        try {
          const response = await doFetch(`${BASE}/history`, { method: 'DELETE', cache: 'no-store' })
          const data = await readJson(response)
          if (!response.ok) throw new Error(data?.error ?? `清除历史失败（${response.status}）`)
          if (data?.ok !== true) throw new Error(data?.error ?? '清除历史失败：服务端未确认清除')
          seq += 1
          clearing = false
          state = { ...state, records: [], total: 0, error: '', loading: false, loadingMore: false, clearing: false }
          emit()
          return true
        } catch (failure) {
          clearing = false
          state = { ...state, loading: false, loadingMore: false, clearing: false, error: failure?.message ?? '清除历史失败' }
          emit()
          return false
        }
      }
      return { load, loadMore, clear, getSnapshot: () => ({ ...state }) }
    }

    const LETTER_OR_DIGIT = {
      a: 29, b: 30, c: 31, d: 32, e: 33, f: 34, g: 35, h: 36, i: 37, j: 38,
      k: 39, l: 40, m: 41, n: 42, o: 43, p: 44, q: 45, r: 46, s: 47, t: 48,
      u: 49, v: 50, w: 51, x: 52, y: 53, z: 54,
      0: 7, 1: 8, 2: 9, 3: 10, 4: 11, 5: 12, 6: 13, 7: 14, 8: 15, 9: 16
    }

    const IOS_HID_MOD = { SHIFT: 0xe1, ALT: 0xe2, GUI: 0xe3 }
    const IOS_KEYCODE_TO_HID = {
      29: 0x04, 30: 0x05, 31: 0x06, 32: 0x07, 33: 0x08, 34: 0x09, 35: 0x0a,
      36: 0x0b, 37: 0x0c, 38: 0x0d, 39: 0x0e, 40: 0x0f, 41: 0x10, 42: 0x11,
      43: 0x12, 44: 0x13, 45: 0x14, 46: 0x15, 47: 0x16, 48: 0x17, 49: 0x18,
      50: 0x19, 51: 0x1a, 52: 0x1b, 53: 0x1c, 54: 0x1d,
      8: 0x1e, 9: 0x1f, 10: 0x20, 11: 0x21, 12: 0x22, 13: 0x23, 14: 0x24, 15: 0x25, 16: 0x26,
      7: 0x27,
      66: 0x28, 67: 0x2a, 61: 0x2b, 62: 0x2c, 111: 0x29, 112: 0x4c, 58: 0x39,
      19: 0x52, 20: 0x51, 21: 0x50, 22: 0x4f,
      122: 0x4a, 123: 0x4d, 92: 0x4b, 93: 0x4e, 124: 0x49
    }
    const IOS_SYMBOL_TO_HID = {
      ' ': [0x2c, false], '\n': [0x28, false], '\r': [0x28, false], '\t': [0x2b, false],
      '-': [0x2d, false], '_': [0x2d, true], '=': [0x2e, false], '+': [0x2e, true],
      '[': [0x2f, false], '{': [0x2f, true], ']': [0x30, false], '}': [0x30, true],
      '\\': [0x31, false], '|': [0x31, true], ';': [0x33, false], ':': [0x33, true],
      "'": [0x34, false], '"': [0x34, true], '`': [0x35, false], '~': [0x35, true],
      ',': [0x36, false], '<': [0x36, true], '.': [0x37, false], '>': [0x37, true],
      '/': [0x38, false], '?': [0x38, true],
      '!': [0x1e, true], '@': [0x1f, true], '#': [0x20, true], '$': [0x21, true],
      '%': [0x22, true], '^': [0x23, true], '&': [0x24, true], '*': [0x25, true],
      '(': [0x26, true], ')': [0x27, true]
    }
    const iosKeycodeToHidUsages = (keycode, metastate = 0) => {
      const usage = IOS_KEYCODE_TO_HID[keycode]
      if (usage === undefined) return null
      const usages = []
      if ((metastate & 0x1) !== 0) usages.push(IOS_HID_MOD.SHIFT)
      if ((metastate & 0x02) !== 0) usages.push(IOS_HID_MOD.ALT)
      if ((metastate & 0x1000) !== 0 || (metastate & 0x10000) !== 0) usages.push(IOS_HID_MOD.GUI)
      usages.push(usage)
      return usages
    }
    const iosCharToHidUsages = (char) => {
      if (typeof char !== 'string' || char.length !== 1) return null
      const code = char.charCodeAt(0)
      if (code >= 0x61 && code <= 0x7a) return [0x04 + (code - 0x61)]
      if (code >= 0x41 && code <= 0x5a) return [IOS_HID_MOD.SHIFT, 0x04 + (code - 0x41)]
      if (code >= 0x31 && code <= 0x39) return [0x1e + (code - 0x31)]
      if (code === 0x30) return [0x27]
      const sym = IOS_SYMBOL_TO_HID[char]
      if (!sym) return null
      return sym[1] ? [IOS_HID_MOD.SHIFT, sym[0]] : [sym[0]]
    }

    const clamp01 = (value) => Math.min(1, Math.max(0, value))
    const deviceKeyOf = (info) => info?.deviceId || `${info?.platform ?? 'android'}:${info?.serial ?? ''}`
    const isForeignEditable = (target) => {
      if (!target || typeof target !== 'object') return false
      if (target.isContentEditable === true) return true
      return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT'
    }
    const statusText = (state) => state === 'running' ? '已连接'
      : state === 'connecting' ? '连接中…'
      : state === 'recovering' ? '自动重连中…'
      : state === 'error' ? '异常' : '未连接'

    // 引擎源码在这里内联（见 scripts/build-client.mjs）。
    // 镜像引擎：拉宿主推来的二进制帧，解视频画到画布、解音频送进 worklet。
// 只依赖传入的画布和消息通道，可运行在 Worker 或主线程。
//
// 与宿主之间的消息：
//   收 init(canvas) / video-writable(writable) / open(streamUrl, controlUrl, hostProxy) / close / reset / mute(muted)
//      audio-port(port) / audio-denied / host-stream-open-ok / host-stream-chunk / host-stream-end / host-stream-error
//   发 meta(payload) / size / geometry / render-mode(mode) / stats(fps) / note / error / audio-start
//      host-stream-open / host-stream-close / host-control
/* global self, createImageBitmap, VideoDecoder, AudioDecoder, EncodedVideoChunk, EncodedAudioChunk, VideoFrame */
function createMirrorEngine({ canvas, post }) {
  const KIND = { VIDEO: 1, AUDIO: 2, META: 3, IMAGE: 4 }
  // 分别记录字节、送入、解码三种时刻。
  const emptyLive = () => ({
    byteAt: 0, feedAt: 0, decodeAt: 0, keyAt: 0, keyRetries: 0,
    restartAt: 0, failures: 0
  })
  // 音频目标缓冲（毫秒），欠载时加厚，稳定后回降；无线额外留足抖动余量。
  const TARGET_MIN = 80
  const TARGET_MAX = 240
  const DECAY_MS = 5000
  const WIFI_TARGET_MIN = 160
  const WIFI_TARGET_MAX = 360
  const WIFI_FLOOR_MAX = 240
  const WIFI_DECAY_MS = 30000
  const BACKLOG_FRAMES = 16
  const TRACK_PACE_MS = 16
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
  const context = canvas.getContext('2d', { alpha: false })
  // OffscreenCanvas 刚转移过来、还没画过任何东西时，合成层可能先显示一块
  // 未初始化的绿色；先铺黑，保证首帧到达前是黑屏。
  try {
    context.fillStyle = '#000'
    context.fillRect(0, 0, canvas.width, canvas.height)
  } catch {}

  const state = {
    streamUrl: '',
    controlUrl: '',
    directVideoUrl: '',
    hostProxy: false,
    hostStream: null,
    hostStreamSeq: 0,
    generation: 0,
    controller: null,
    stopped: true,
    pageVisible: true,
    resumeUntil: 0,
    size: { width: 0, height: 0 },
    sizeReported: { width: 0, height: 0 },
    // 设备上报的顺时针旋转角（0/90/180/270）：优先取流内朝向包。
    rotation: 0,
    // 是否已从视频流收到过朝向（收到后 meta 的旧值不再覆盖）。
    streamRotation: false,
    // 朝向变化后的保持期：期间不清队列、不呈现新帧（画面停在上一帧），
    // 避免旧朝向的内容被按新角度画出来闪一帧侧躺画面。
    rotationHoldUntil: 0,
    platform: null,
    wireless: false,
    screen: null,
    geometry: null,
    // 面板显示尺寸（CSS 像素 + DPR）：画布 backing 按它封顶。
    viewport: { width: 0, height: 0, dpr: 1 },
    renderScale: 1,
    video: {
      decoder: null, codec: '', configKey: '', key: true, fed: false,
      lengthPrefixed: false, externalCodec: '', externalDescription: null,
      // 直连视频是否已发过故障提示：恢复后用它清掉面板上的提示。
      directNote: false,
      // 媒体管线写入端：非空时解码帧走 video 轨道，不再经过画布合成。
      writer: null, externalWriter: false, renderMode: '',
      trackQueue: [], trackWriting: false, trackTimer: null, trackWriteAt: 0,
      pending: [], present: null, presentAt: 0
    },
    audio: {
      decoder: null, description: null, port: null, target: TARGET_MIN, floor: TARGET_MIN,
      muted: false, failed: false, requested: false, lastUnderrun: 0, lastDecay: 0,
      // 会话是否提供音频：null 表示还没收到宿主 meta（设置里关掉声音时为 false）。
      available: null,
      // 直连 sidecar 的 PCM 已接通：宿主转发的同一路音频此时丢掉，避免双份。
      direct: false,
      // 已向宿主请求按需开启/关闭音频中转的当前状态。
      relay: false,
      // 已经发起过直连订阅的 generation，避免重复订阅。
      directGeneration: -1
    },
    live: emptyLive(),
    counter: { received: 0, at: 0 },
    watchdog: null,
    decay: null
  }

  /** 宿主帧格式：[u32 长度][u8 类型][载荷]，可能任意切包。 */
  class FrameParser {
    constructor() {
      this.buffer = new Uint8Array(0)
    }

    push(chunk) {
      const merged = new Uint8Array(this.buffer.length + chunk.length)
      merged.set(this.buffer, 0)
      merged.set(chunk, this.buffer.length)
      this.buffer = merged
      const frames = []
      for (;;) {
        if (this.buffer.length < 4) break
        const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, 4)
        const length = view.getUint32(0)
        if (length < 1 || length > 64 * 1024 * 1024) {
          // 长度异常时丢弃缓冲。
          this.buffer = new Uint8Array(0)
          break
        }
        if (this.buffer.length < 4 + length) break
        frames.push({ kind: this.buffer[4], payload: this.buffer.subarray(5, 4 + length) })
        this.buffer = this.buffer.subarray(4 + length)
      }
      return frames
    }
  }

  /** 按起始码切出 NAL 单元（去掉 00 00 01 / 00 00 00 01）。 */
  function splitNals(data) {
    const nals = []
    let start = -1
    for (let i = 0; i + 2 < data.length; i += 1) {
      const isThree = data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1
      const isFour = i + 3 < data.length && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1
      if (!isThree && !isFour) continue
      if (start >= 0) nals.push(data.subarray(start, i))
      start = i + (isFour ? 4 : 3)
      i += isFour ? 3 : 2
    }
    if (start >= 0 && start < data.length) nals.push(data.subarray(start))
    return nals
  }

  /** Annex-B 访问单元 → AVCC（每个 NAL 前加 4 字节大端长度）。 */
  function toAvcc(data) {
    const nals = splitNals(data)
    if (nals.length === 0) return null
    let total = 0
    for (const nal of nals) total += 4 + nal.length
    const out = new Uint8Array(total)
    let offset = 0
    for (const nal of nals) {
      out[offset] = (nal.length >>> 24) & 0xff
      out[offset + 1] = (nal.length >>> 16) & 0xff
      out[offset + 2] = (nal.length >>> 8) & 0xff
      out[offset + 3] = nal.length & 0xff
      out.set(nal, offset + 4)
      offset += 4 + nal.length
    }
    return out
  }

  /** 配置包指纹：长度 + 内容摘要。 */
  function fingerprintConfig(config, data) {
    let hash = 0
    for (let i = 0; i < data.length; i += 1) hash = ((hash << 5) - hash + data[i]) | 0
    return `${config.codec}:${data.length}:${hash}`
  }

  /** 从配置包里取 SPS/PPS，拼 avcC；codec 字符串也由 SPS 前三字节决定。 */
  function parseConfig(data) {
    const nals = splitNals(data)
    const sps = nals.find((nal) => (nal[0] & 0x1f) === 7)
    const pps = nals.find((nal) => (nal[0] & 0x1f) === 8)
    if (!sps || sps.length < 4) return null
    const hex = (value) => value.toString(16).padStart(2, '0')
    const codec = `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`
    if (!pps) return { codec, description: null }
    const description = new Uint8Array(11 + sps.length + pps.length)
    description[0] = 1 // configurationVersion
    description[1] = sps[1] // AVCProfileIndication
    description[2] = sps[2] // profile_compatibility
    description[3] = sps[3] // AVCLevelIndication
    description[4] = 0xff // 6 bits reserved + lengthSizeMinusOne = 3
    description[5] = 0xe1 // 3 bits reserved + numOfSequenceParameterSets = 1
    description[6] = (sps.length >>> 8) & 0xff
    description[7] = sps.length & 0xff
    description.set(sps, 8)
    let offset = 8 + sps.length
    description[offset] = 1 // numOfPictureParameterSets
    description[offset + 1] = (pps.length >>> 8) & 0xff
    description[offset + 2] = pps.length & 0xff
    description.set(pps, offset + 3)
    return { codec, description }
  }

  const emit = (message, transfer) => {
    try { post(message, transfer) } catch {}
  }

  function resize(width, height) {
    // 画布 backing 按实际显示尺寸封顶：面板只有几百像素宽，按设备全分辨率
    // 提交合成会每帧上传十几 MB 纹理，和界面渲染抢合成器。
    const viewport = state.viewport
    const dpr = viewport.dpr || 1
    const limitW = viewport.width > 0 ? viewport.width * dpr : width
    const limitH = viewport.height > 0 ? viewport.height * dpr : height
    const scale = Math.min(1, limitW / width, limitH / height)
    // 量化到 16px 步进：拖动侧边栏时不会每像素重分配画布。
    const snap = (value) => Math.max(16, Math.round(value / 16) * 16)
    const backingW = snap(width * scale)
    const backingH = snap(height * scale)
    // 按实际 backing 计算绘制比例，而不是直接用 scale：量化可能把 backing 向下取整，
    // 若仍按 scale 绘制，画面边缘会超出画布被裁掉。取可完整容纳的最大比例即可避免裁切。
    state.renderScale = Math.min(backingW / width, backingH / height)
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW
      canvas.height = backingH
    }
    state.size = { width, height }
    if (state.sizeReported.width !== width || state.sizeReported.height !== height) {
      state.sizeReported = { width, height }
      emit({ type: 'size', width, height })
    }
  }

  function reportRenderMode(mode) {
    if (state.video.renderMode === mode) return
    state.video.renderMode = mode
    emit({ type: 'render-mode', mode })
  }

  /** 绑定主线程 MediaStreamTrackGenerator 转移来的视频写入流。 */
  function attachVideoWritable(writable) {
    if (!writable || typeof writable.getWriter !== 'function') return false
    try {
      if (state.video.writer) {
        try { state.video.writer.releaseLock?.() } catch {}
      }
      state.video.writer = writable.getWriter()
      state.video.externalWriter = true
      return true
    } catch {
      state.video.writer = null
      state.video.externalWriter = false
      return false
    }
  }

  /**
   * 解码帧优先走媒体管线，由 Chromium 的独立视频合成线程与硬件叠加层上屏，
   * 避免同页画布和聊天区抢占主线程绘制与 2D 合成器。
   */
  function ensureVideoTrack() {
    if (state.video.writer) {
      reportRenderMode('video')
      return
    }
    if (typeof VideoTrackGenerator !== 'function') {
      reportRenderMode('canvas')
      return
    }
    try {
      const generator = new VideoTrackGenerator()
      state.video.writer = generator.writable.getWriter()
      state.video.externalWriter = false
      // 轨道转移给主线程后 Worker 这边就失效了，只保留写入端。
      emit({ type: 'track', track: generator.track }, [generator.track])
      reportRenderMode('video')
    } catch {
      state.video.writer = null
      state.video.externalWriter = false
      reportRenderMode('canvas')
    }
  }

  /** 由解码帧尺寸推出画面几何：画布与媒体管线共用同一套朝向规则。 */
  function geometryFor(fw, fh) {
    const screen = state.screen
    const nativeLandscape = screen ? screen.width > screen.height : fw > fh
    const rotation = (fw > fh) === nativeLandscape ? state.rotation : 0
    const sideways = rotation % 180 !== 0
    const sourceLandscape = fw > fh
    const baseW = screen ? (sourceLandscape === nativeLandscape ? screen.width : screen.height) : fw
    const baseH = screen ? (sourceLandscape === nativeLandscape ? screen.height : screen.width) : fh
    return { width: sideways ? baseH : baseW, height: sideways ? baseW : baseH, rotation, baseW, baseH }
  }

  /** 媒体管线不画布：几何随解码帧尺寸变化上报，供主线程摆放 video。 */
  function syncVideoGeometry(fw, fh) {
    if (!state.video.writer || !(fw > 0) || !(fh > 0)) return
    const next = state.platform === 'ios'
      ? geometryFor(fw, fh)
      : { width: fw, height: fh, rotation: 0, baseW: fw, baseH: fh }
    const prev = state.geometry
    if (prev && prev.width === next.width && prev.height === next.height && prev.rotation === next.rotation) return
    state.geometry = next
    emit({ type: 'geometry', width: next.width, height: next.height, rotation: next.rotation })
  }

  function clearTrackTimer() {
    if (state.video.trackTimer !== null) {
      clearTimeout(state.video.trackTimer)
      state.video.trackTimer = null
    }
  }

  function dropTrackQueue(keepLatest = 0) {
    clearTrackTimer()
    const queue = state.video.trackQueue
    while (queue.length > keepLatest) {
      try { queue.shift().close() } catch {}
    }
  }

  /** 4 帧 FIFO + 16 ms 按需节拍写入媒体轨道：稳态零额外延迟，突发到帧时匀出而不丢弃中间帧。 */
  function pumpTrackFrame() {
    const writer = state.video.writer
    const queue = state.video.trackQueue
    if (!writer || queue.length === 0 || state.video.trackWriting) return
    const wait = state.video.trackWriteAt > 0 ? TRACK_PACE_MS - (nowMs() - state.video.trackWriteAt) : 0
    if (wait > 1) {
      if (state.video.trackTimer === null) {
        state.video.trackTimer = setTimeout(() => {
          state.video.trackTimer = null
          pumpTrackFrame()
        }, Math.ceil(wait))
      }
      return
    }
    clearTrackTimer()
    if (writer.desiredSize !== null && writer.desiredSize <= 0) {
      if (!writer.ready) return
      state.video.trackWriting = true
      Promise.resolve(writer.ready).then(() => {
        state.video.trackWriting = false
        if (state.video.writer === writer && (writer.desiredSize === null || writer.desiredSize > 0)) {
          pumpTrackFrame()
        }
      }, () => {
        state.video.trackWriting = false
      })
      return
    }
    const frame = queue.shift()
    state.video.trackWriteAt = nowMs()
    state.video.trackWriting = true
    syncVideoGeometry(frame.displayWidth, frame.displayHeight)
    writer.write(frame).then(() => {
      // 跨线程转移的 WritableStream 会克隆 VideoFrame 引用，写完后显式释放本侧句柄；
      // 同线程轨道已接管并关闭时，重复 close() 按规范是空操作。
      try { frame.close() } catch {}
      state.video.trackWriting = false
      pumpTrackFrame()
    }, () => {
      try { frame.close() } catch {}
      state.video.trackWriting = false
      if (state.video.writer === writer && writer.desiredSize === null) {
        state.video.writer = null
        state.video.externalWriter = false
        dropTrackQueue()
        reportRenderMode('canvas')
        return
      }
      pumpTrackFrame()
    })
  }

  /** 发送宿主控制请求；自定义协议下的 Worker 委托主线程代发，以携带桌面端渲染进程鉴权头。 */
  function postHostControl(url) {
    if (state.hostProxy) {
      emit({ type: 'host-control', url })
      return
    }
    fetch(url, { method: 'POST', cache: 'no-store' }).catch(() => {})
  }

  /** 请求服务端发送关键帧/重建编码会话，限频 1.5 秒；直连模式优先直发独立端口。 */
  function requestKeyframe(force = false) {
    const now = Date.now()
    if (!force && now - state.live.keyAt < 1500) return
    state.live.keyAt = now
    const fallback = () => {
      if (!state.controlUrl) return
      const separator = state.controlUrl.includes('?') ? '&' : '?'
      postHostControl(`${state.controlUrl}${separator}kind=reset`)
    }
    if (state.platform === 'ios' && state.directVideoUrl.endsWith('/stream.bin')) {
      const pliUrl = `${state.directVideoUrl.slice(0, -'/stream.bin'.length)}/pli`
      fetch(pliUrl, { method: 'POST', cache: 'no-store' }).then((res) => {
        if (!res?.ok) fallback()
      }, fallback)
      return
    }
    if (state.platform === 'android' && state.directVideoUrl.endsWith('/frames.bin')) {
      const resetUrl = `${state.directVideoUrl.slice(0, -'/frames.bin'.length)}/reset`
      fetch(resetUrl, { method: 'POST', cache: 'no-store' }).then((res) => {
        if (!res?.ok) fallback()
      }, fallback)
      return
    }
    fallback()
  }

  function dropPending() {
    const pending = state.video.pending
    while (pending.length > 0) {
      try { pending.shift().close() } catch {}
    }
  }

  function clearCanvas() {
    try {
      // 先复位变换矩阵：遗留的缩放会把黑底画成左上角一小块。
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.fillStyle = '#000'
      context.fillRect(0, 0, canvas.width, canvas.height)
    } catch {}
  }

  // 先合成到中间画布，避免直接把 HEVC 解码纹理交给面板。
  let iosScratch = null
  let iosScratchCtx = null
  function iosScratchFor(width, height) {
    if (!iosScratch) {
      iosScratch = new OffscreenCanvas(width, height)
      iosScratchCtx = iosScratch.getContext('2d', { alpha: false })
    } else if (iosScratch.width !== width || iosScratch.height !== height) {
      iosScratch.width = width
      iosScratch.height = height
    }
    return iosScratchCtx
  }

  // Worker 的 rAF 与页面主线程的渲染节拍绑定：聊天区流式渲染占住主线程时
  // rAF 停摆、呈现队列溢出丢帧（fps 不掉但画面顿）。Worker 里改用定时器排
  // 空，与主线程彻底解耦；主线程回退路径仍用 rAF 对齐 vsync。
  let iosPresentCancel = null
  function schedulePresent() {
    if (iosPresentCancel) return
    const present = () => {
      iosPresentCancel = null
      if (Date.now() < state.rotationHoldUntil) {
        schedulePresent()
        return
      }
      presentFrame()
      // 队列里还有帧就继续排下去，避免要等下一条解码输出才推进。
      if (state.video.pending.length > 0) schedulePresent()
    }
    if (typeof Window !== 'undefined' && typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(present)
      iosPresentCancel = () => cancelAnimationFrame(id)
    } else {
      const elapsed = state.video.presentAt > 0 ? nowMs() - state.video.presentAt : TRACK_PACE_MS
      const delay = Math.max(0, Math.ceil(TRACK_PACE_MS - elapsed))
      const id = setTimeout(present, delay)
      iosPresentCancel = () => clearTimeout(id)
    }
  }

  function startPresenter() {
    if (state.platform !== 'ios') {
      if (!state.video.present) state.video.present = setInterval(presentFrame, 16)
      return
    }
    schedulePresent()
  }

  function presentFrame() {
    const frame = state.video.pending.shift()
    if (!frame) return
    if (Date.now() < state.rotationHoldUntil) {
      try { frame.close() } catch {}
      return
    }
    state.video.presentAt = nowMs()
    try {
      if (state.platform === 'ios') {
        const next = geometryFor(frame.displayWidth, frame.displayHeight)
        const prev = state.geometry
        if (!prev || prev.width !== next.width || prev.height !== next.height || prev.rotation !== next.rotation) {
          state.geometry = next
          resize(next.width, next.height)
          emit({ type: 'geometry', width: next.width, height: next.height, rotation: next.rotation })
        }
        // 绘制坐标是设备像素，画布 backing 可能更小：按比例缩放一次。
        context.setTransform(state.renderScale, 0, 0, state.renderScale, 0, 0)
        // 尺寸跟随输出而非解码缓冲，避免编码尺寸波动时重分配画布。
        if (next.rotation === 0) {
          // 无旋转时直接合成，省掉一次全分辨率中转绘制。
          context.drawImage(frame, 0, 0, next.baseW, next.baseH)
        } else {
          iosScratchFor(next.baseW, next.baseH).drawImage(frame, 0, 0, next.baseW, next.baseH)
          context.save()
          try {
            context.translate(next.width / 2, next.height / 2)
            context.rotate(next.rotation * Math.PI / 180)
            context.drawImage(iosScratch, -next.baseW / 2, -next.baseH / 2)
          } finally { context.restore() }
        }
      } else {
        // 始终按解码帧的完整显示尺寸绘制。不能根据像素内容猜黑边：
        // 深色画面、转场或熄屏时的关键帧会被误判成“黑边”，导致正常画面被裁切。
        resize(frame.displayWidth, frame.displayHeight)
        context.setTransform(state.renderScale, 0, 0, state.renderScale, 0, 0)
        context.drawImage(frame, 0, 0, frame.displayWidth, frame.displayHeight)
      }
    } catch {}
    try { frame.close() } catch {}
  }

  function closeDecoder() {
    if (iosPresentCancel) {
      iosPresentCancel()
      iosPresentCancel = null
    }
    dropTrackQueue()
    state.video.trackWriteAt = 0
    state.video.presentAt = 0
    try { state.video.decoder?.close() } catch {}
    state.video.decoder = null
    state.video.codec = ''
    state.video.key = true
    dropPending()
  }

  function ensureDecoder(codec, description) {
    closeDecoder()
    ensureVideoTrack()
    const decoder = new VideoDecoder({
      output: (frame) => {
        state.live.decodeAt = Date.now()
        const writer = state.video.writer
        if (writer) {
          const outputFrame = frame
          const queue = state.video.trackQueue
          queue.push(outputFrame)
          while (queue.length > 4) {
            try { queue.shift().close() } catch {}
          }
          pumpTrackFrame()
          return
        }
        const pending = state.video.pending
        // 两端统一排队呈现：短时卡顿由队列吸收，超过 4 帧才丢最旧的，避免延迟无限增长。
        pending.push(frame)
        while (pending.length > 4) {
          try { pending.shift().close() } catch {}
        }
        startPresenter()
      },
      error: (failure) => {
        // 解码器报错后丢弃并重连。
        if (state.video.decoder === decoder) closeDecoder()
        emit({ type: 'note', message: `解码器重建中：${failure.message}` })
        const now = Date.now()
        if (now - state.live.restartAt > 1500) {
          state.live.restartAt = now
          restart()
        }
      }
    })
    // 有 avcC 时按 AVCC 解码，否则按 Annex-B。
    const base = description
      ? { codec, description, optimizeForLatency: true }
      : { codec, optimizeForLatency: true, avc: { format: 'annexb' } }
    try {
      decoder.configure(base)
    } catch {
      try {
        // 失败时使用浏览器默认配置。
        decoder.configure({ ...base, hardwareAcceleration: 'no-preference' })
      } catch (failure) {
        try { decoder.close() } catch {}
        emit({ type: 'error', message: `解码器配置失败：${failure.message}` })
        return null
      }
    }
    if (decoder.state !== 'configured') {
      try { decoder.close() } catch {}
      return null
    }
    state.video.decoder = decoder
    state.video.codec = codec
    state.video.key = true
    state.video.fed = false
    return decoder
  }

  /** 音频链路：Opus 解码 → 宿主侧的 AudioWorklet 环形缓冲 → 扬声器。 */
  function ensureAudioDecoder() {
    const audio = state.audio
    if (audio.decoder || audio.failed || !audio.description || !audio.port) return
    try {
      const decoder = new AudioDecoder({
        output: (data) => {
          const port = state.audio.port
          if (!port) {
            data.close()
            return
          }
          try {
            const frames = data.numberOfFrames
            const left = new Float32Array(frames)
            data.copyTo(left, { planeIndex: 0, format: 'f32-planar' })
            if (data.numberOfChannels > 1) {
              const right = new Float32Array(frames)
              data.copyTo(right, { planeIndex: 1, format: 'f32-planar' })
              port.postMessage({ type: 'pcm', left, right }, [left.buffer, right.buffer])
            } else {
              port.postMessage({ type: 'pcm', left }, [left.buffer])
            }
          } catch {}
          data.close()
        },
        error: (failure) => {
          // 音频解码出错：本会话内停止音频，并说明原因。
          state.audio.failed = true
          emit({ type: 'note', message: `音频解码失败：${failure?.message ?? '未知错误'}` })
        }
      })
      decoder.configure({
        codec: 'opus', sampleRate: 48000, numberOfChannels: 2, description: audio.description
      })
      audio.decoder = decoder
    } catch (failure) {
      audio.failed = true
      emit({ type: 'note', message: `音频解码不可用：${failure?.message ?? '未知错误'}` })
    }
  }

  function audioBounds() {
    return state.wireless
      ? { min: WIFI_TARGET_MIN, max: WIFI_TARGET_MAX, decayMs: WIFI_DECAY_MS }
      : { min: TARGET_MIN, max: TARGET_MAX, decayMs: DECAY_MS }
  }

  function attachAudioPort(port) {
    state.audio.port = port
    port.onmessage = (event) => {
      if (event.data?.type !== 'underrun') return
      const audio = state.audio
      audio.lastUnderrun = Date.now()
      const { max } = audioBounds()
      // 无线欠载时顺手记住本会话安全水位下限，防止冷却后退回已欠载的区间。
      if (state.wireless) {
        audio.floor = Math.min(WIFI_FLOOR_MAX, Math.max(audio.floor, audio.target + 20))
      }
      const next = Math.min(max, audio.target + 40)
      if (next === audio.target) return
      audio.target = next
      port.postMessage({ type: 'target', ms: next })
    }
    port.postMessage({ type: 'target', ms: state.audio.target })
    ensureAudioDecoder()
  }

  function resetAudio() {
    try { state.audio.decoder?.close() } catch {}
    state.audio.decoder = null
    state.audio.port?.postMessage({ type: 'reset' })
  }

  /** 直连音频不可用时按需通知宿主代收 /audio.bin，恢复直连后立刻停掉宿主中转。 */
  function setAudioRelay(on) {
    if (state.audio.relay === on || !state.controlUrl || state.platform !== 'ios') return
    state.audio.relay = on
    const separator = state.controlUrl.includes('?') ? '&' : '?'
    postHostControl(`${state.controlUrl}${separator}kind=audio-relay&on=${on ? 1 : 0}`)
  }

  /** 确认会话有音频后再直连订阅：设置里关掉声音时不能去起设备侧的音频会话。 */
  function startDirectAudio() {
    const audio = state.audio
    if (audio.available !== true || !state.controller) return
    if (!state.directVideoUrl.endsWith('/stream.bin')) return
    if (audio.directGeneration === state.generation) return
    audio.directGeneration = state.generation
    pumpDirectAudio(state.controller, state.generation).catch(() => {})
  }

  function applyMeta(payload) {
    if (payload.type === 'error') {
      emit({ type: 'error', message: payload.message ?? '会话出错' })
      return
    }
    if (payload.type !== 'meta') return
    if (typeof payload.audio === 'boolean') state.audio.available = payload.audio
    if (payload.platform) state.platform = payload.platform
    const wireless = payload.connection === 'wifi' ||
      (typeof payload.serial === 'string' && (payload.serial.startsWith('wifi:') || payload.serial.includes(':')))
    if (wireless && !state.wireless) {
      state.wireless = true
      state.audio.floor = Math.max(state.audio.floor, WIFI_TARGET_MIN)
      if (state.audio.target < state.audio.floor) {
        state.audio.target = state.audio.floor
        state.audio.port?.postMessage({ type: 'target', ms: state.audio.target })
      }
    }
    // 直连视频地址以宿主 meta 的端口为准：宿主已不再中转音视频，
    // 客户端漏传时在这里补上，其余字段照常处理完再重连。
    let healDirect = false
    if (payload.videoPort && !state.directVideoUrl) {
      if (state.platform === 'ios') {
        state.directVideoUrl = `http://127.0.0.1:${payload.videoPort}/stream.bin`
        healDirect = true
      } else if (state.platform === 'android') {
        state.directVideoUrl = `http://127.0.0.1:${payload.videoPort}/frames.bin`
        healDirect = true
      }
    }
    // 宿主 meta 里的朝向是会话启动时的快照，视频不再经宿主转发后它不会更新；
    // 一旦收到过流内的朝向包，就以流为准，避免重连时被旧值覆盖回去。
    if (Number.isFinite(payload.rotation) && !state.streamRotation) {
      const degrees = ((payload.rotation % 360) + 360) % 360
      if (degrees !== state.rotation && state.live.decodeAt > 0) {
        state.rotationHoldUntil = Date.now() + 220
      }
      state.rotation = degrees
    }
    if (payload.screen?.width > 0 && payload.screen?.height > 0) state.screen = payload.screen
    if (payload.videoCodec && payload.videoDescription) {
      try {
        const binary = self.atob(payload.videoDescription)
        const desc = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) desc[i] = binary.charCodeAt(i)
        state.video.lengthPrefixed = true
        state.video.externalCodec = payload.videoCodec
        state.video.externalDescription = desc
        const fingerprint = `${payload.videoCodec}:${payload.videoDescription}`
        const usable = state.video.decoder?.state === 'configured' && state.video.codec === payload.videoCodec
        if (fingerprint !== state.video.configKey || !usable) {
          state.video.configKey = fingerprint
          ensureDecoder(payload.videoCodec, desc)
        }
      } catch {}
    } else if (payload.platform === 'android') {
      state.video.lengthPrefixed = false
      state.video.externalCodec = ''
      state.video.externalDescription = null
    }
    if (payload.screen) {
      // 尺寸只认解码帧，避免与宿主上报值互相拉扯导致清屏。
      if (state.live.decodeAt === 0) {
        state.size = { width: payload.screen.width, height: payload.screen.height }
      }
    }
    emit({ type: 'meta', payload })
    // 补齐直连地址后重连，让视频泵按新地址重新订阅。
    if (healDirect && !state.stopped) restart()
    startDirectAudio()
  }

  function flushStats(now = Date.now()) {
    const elapsed = now - state.counter.at
    if (elapsed < 1000) return
    const fps = Math.round((state.counter.received * 1000) / elapsed)
    emit({ type: 'stats', fps })
    state.counter = { received: 0, at: now }
  }

  async function drawImage(payload) {
    try {
      reportRenderMode('canvas')
      const bitmap = await createImageBitmap(new Blob([payload], { type: 'image/png' }))
      resize(bitmap.width, bitmap.height)
      context.setTransform(state.renderScale, 0, 0, state.renderScale, 0, 0)
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
    } catch {}
  }

  function handleVideo(payload) {
    const flags = payload[0]
    const pts = Number(new DataView(payload.buffer, payload.byteOffset + 1, 8).getBigUint64(0))
    const data = payload.subarray(9)
    if (data.length === 0) return
    state.counter.received += 1
    const now = Date.now()
    state.live.feedAt = now
    flushStats(now)
    if ((flags & 0x40) !== 0) {
      // 配置包用于构建 avcC；内容未变时保持解码器不变。
      state.video.lengthPrefixed = false
      const config = parseConfig(data)
      if (!config) return
      const fingerprint = fingerprintConfig(config, data)
      const changed = fingerprint !== state.video.configKey
      state.video.configKey = fingerprint
      const usable = state.video.decoder?.state === 'configured' && state.video.codec === config.codec
      if (changed || !usable) {
        closeDecoder()
        ensureDecoder(config.codec, config.description)
      }
      return
    }
    const isKey = (flags & 0x20) !== 0
    const isReset = (flags & 0x10) !== 0
    const reusable = !state.video.fed && state.video.decoder?.state === 'configured' && state.video.codec === state.video.externalCodec
    if (isReset && isKey && state.video.externalCodec && state.video.externalDescription && !reusable) {
      ensureDecoder(state.video.externalCodec, state.video.externalDescription)
    } else if ((!state.video.decoder || state.video.decoder.state !== 'configured') && state.video.externalCodec && state.video.externalDescription) {
      ensureDecoder(state.video.externalCodec, state.video.externalDescription)
    }
    const decoder = state.video.decoder
    if (!decoder || decoder.state !== 'configured') {
      if (decoder?.state === 'closed') closeDecoder()
      return
    }
    // 队列过深时请求新关键帧，期间只接收关键帧。
    if (decoder.decodeQueueSize > BACKLOG_FRAMES && !state.video.key) {
      state.video.key = true
      requestKeyframe(true)
    }
    // 新建或刚重同步的解码器没有参考帧，只接受关键帧。
    if (state.video.key) {
      if (!isKey) return
      state.video.key = false
      state.live.keyRetries = 0
    }
    const chunkData = state.video.lengthPrefixed ? data : toAvcc(data)
    if (!chunkData) return
    try {
      state.video.fed = true
      decoder.decode(new EncodedVideoChunk({ type: isKey ? 'key' : 'delta', timestamp: pts, data: chunkData }))
    } catch (failure) {
      // 解码器不可用时丢弃并重连。
      closeDecoder()
      const now = Date.now()
      if (now - state.live.restartAt > 1500) {
        state.live.restartAt = now
        emit({ type: 'note', message: `解码器异常，正在重建画面：${failure.message}` })
        restart()
      }
    }
  }

  /** iOS 48kHz 立体声 s16le 交错 PCM → 两条 f32 平面，交给 AudioWorklet。 */
  function pushPcm(data) {
    const audio = state.audio
    if (audio.available === false) return
    if (!audio.requested && !audio.failed && !audio.port) {
      audio.requested = true
      emit({ type: 'audio-start' })
    }
    if (audio.muted || !audio.port) return
    const frames = Math.floor(data.byteLength / 4)
    if (frames <= 0) return
    const view = new DataView(data.buffer, data.byteOffset, frames * 4)
    const left = new Float32Array(frames)
    const right = new Float32Array(frames)
    for (let i = 0; i < frames; i += 1) {
      left[i] = view.getInt16(i * 4, true) / 32768
      right[i] = view.getInt16(i * 4 + 2, true) / 32768
    }
    try {
      audio.port.postMessage({ type: 'pcm', left, right }, [left.buffer, right.buffer])
    } catch {}
  }

  function handleAudio(payload) {
    const flags = payload[0]
    const pts = Number(new DataView(payload.buffer, payload.byteOffset + 1, 8).getBigUint64(0))
    const data = payload.subarray(9)
    if (data.length === 0) return
    const audio = state.audio
    if ((flags & 0x01) !== 0) {
      // 宿主流里出现 PCM，说明本会话确实有音频（meta 可能还没到）。
      if (audio.available === null) audio.available = true
      // 直连音频在线时，宿主转发的同一路 PCM 会重复播放。
      if (audio.direct) return
      startDirectAudio()
      pushPcm(data)
      return
    }
    if ((flags & 0x40) !== 0) {
      // 保存 OpusHead 配置包。
      const head = new TextDecoder('latin1').decode(data.subarray(0, 8))
      audio.description = head.startsWith('OpusHead') ? data : null
      if (audio.description && !audio.requested && !audio.failed && !audio.port) {
        audio.requested = true
        emit({ type: 'audio-start' })
      }
      ensureAudioDecoder()
      return
    }
    if (audio.muted) return
    if (!audio.decoder) ensureAudioDecoder()
    if (!audio.decoder) return
    try {
      audio.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: pts, data }))
    } catch {}
  }

  // iOS sidecar 直连视频流：宿主事件循环同时承担 DSH 主对话的流式解析，
  // 视频经宿主中转会被成片推迟（fps 掉到 30-40）。Worker 直接订阅本机
  // sidecar 的 /stream.bin，音频与元数据仍走宿主流（音频有缓冲垫不受影响）。

  // 订阅前向 sidecar 的 /codec 读取当前朝向与屏幕尺寸：/codec 按请求时
  // 的设备状态生成，是重开后恢复朝向的唯一可靠来源。
  async function seedDirectState(parentSignal) {
    if (!state.directVideoUrl.endsWith('/stream.bin')) return
    const controller = new AbortController()
    const abort = () => controller.abort()
    parentSignal?.addEventListener?.('abort', abort)
    const timer = setTimeout(abort, 2000)
    try {
      const response = await fetch(`${state.directVideoUrl.slice(0, -'/stream.bin'.length)}/codec`, {
        cache: 'no-store',
        signal: controller.signal
      })
      if (!response.ok) return
      const info = await response.json()
      if (!info || typeof info !== 'object') return
      const rotation = Number(info.display?.rotation)
      if (Number.isFinite(rotation)) {
        state.rotation = ((rotation % 360) + 360) % 360
        state.streamRotation = true
      }
      if (info.display?.width > 0 && info.display?.height > 0) {
        state.screen = { width: info.display.width, height: info.display.height }
      }
    } catch {} finally {
      clearTimeout(timer)
      parentSignal?.removeEventListener?.('abort', abort)
    }
  }

  async function pumpDirectVideo(controller, generation) {
    // PTS 跨重连保持单调递增，重连后订阅从 sidecar 缓存关键帧重新引导。
    let pts = 0
    let directFaulted = false
    while (generation === state.generation) {
      try {
        // 订阅前先补种当前朝向与屏幕尺寸（引擎重开后二者已被清零，
        // 宿主 meta 只有启动快照，流内朝向包只在变化时广播）。
        await seedDirectState(controller.signal)
        const response = await fetch(state.directVideoUrl, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok || !response.body) throw new Error(`直连流失败（${response.status}）`)
        if (generation !== state.generation) return
        const reader = response.body.getReader()
        let buffer = new Uint8Array(0)
        // 首个数据块到达即视为直连已恢复：清掉之前的故障提示。
        let recovered = false
        // 新订阅先收缓存关键帧（type=0），广播循环按住增量帧等 PLI 触发的
        // 新鲜关键帧（type=2）；从它开始解码，避免吃到缺参考帧的增量。
        let bootstrapped = false
        let waitingForKey = true
        const head = new Uint8Array(9)
        const view = new DataView(head.buffer)
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (generation !== state.generation) return
          if (!value) continue
          state.live.byteAt = Date.now()
          state.live.failures = 0
          if (!recovered) {
            recovered = true
            if (state.video.directNote) {
              state.video.directNote = false
              emit({ type: 'note', message: '' })
            }
          }
          // fetch 已剥掉 HTTP chunked 编码，读到的是 [u32 大端长度][type][AU]
          // 连续流；u32 长度包含 type 字节，与宿主 LengthPrefixedParser 同语义。
          const merged = buffer.length ? concatBytes(buffer, value) : value
          let offset = 0
          while (merged.length - offset >= 4) {
            const size = (merged[offset] << 24) | (merged[offset + 1] << 16) | (merged[offset + 2] << 8) | merged[offset + 3]
            // 尺寸越界视为流损坏，丢弃缓冲等待新数据。
            if (size < 1 || size > 8 * 1024 * 1024) { offset = -1; break }
            if (merged.length - offset < 4 + size) break
            const packet = merged.subarray(offset + 4, offset + 4 + size)
            offset += 4 + size
            const type = packet[0]
            // type 3 是编码参数 JSON，type 4 是朝向变化 JSON：都不送解码器。
            if (type === 3 || type === 4) {
              try {
                const info = JSON.parse(new TextDecoder().decode(packet.subarray(1)))
                const rotation = type === 4 ? info.rotation : info.display?.rotation
                if (Number.isFinite(rotation)) {
                  const degrees = ((rotation % 360) + 360) % 360
                  if (degrees !== state.rotation && state.live.decodeAt > 0) {
                    state.rotationHoldUntil = Date.now() + 220
                  }
                  state.rotation = degrees
                  state.streamRotation = true
                }
                if (type === 3 && info.display?.width > 0 && info.display?.height > 0) {
                  state.screen = { width: info.display.width, height: info.display.height }
                }
              } catch {}
              continue
            }
            if (!bootstrapped) {
              if (type !== 2) continue
              bootstrapped = true
            }
            const isKey = type !== 1
            const wasWaiting = waitingForKey
            if (wasWaiting && !isKey) continue
            waitingForKey = false
            // 用真实单调到达时间作 PTS，贴合 DisplayService 的可变帧率节拍。
            const nowUs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 1000)
            pts = Math.max(pts + 1, nowUs)
            head[0] = (isKey ? 0x20 : 0) | (type === 2 || wasWaiting ? 0x10 : 0)
            view.setBigUint64(1, BigInt(pts))
            handleVideo(concatBytes(head, packet.subarray(1)))
          }
          buffer = offset > 0 ? merged.subarray(offset) : (offset === 0 ? merged : new Uint8Array(0))
        }
      } catch (failure) {
        if (failure?.name === 'AbortError') return
        // 断开过程里 sidecar 先被杀掉，这条连接会以 network error 失败；
        // 已经在停或换代时不算故障，不打扰用户。
        if (state.stopped || generation !== state.generation) return
        // 直连失败不再静默：面板提示一次原因（端口不通、CORS 等）。
        if (!directFaulted) {
          directFaulted = true
          state.video.directNote = true
          emit({ type: 'note', message: `视频直连失败：${failure?.message ?? '未知错误'}` })
        }
      }
      // 连接结束：sidecar 可能重启了流，稍等后重新订阅。
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  /**
   * 音频直连 sidecar：和视频同源同端口。宿主事件循环被主对话的流式解析占住时，
   * 经宿主中转的 PCM 会成串迟到，worklet 缓冲因此欠载或溢出（滋滋噗噗）。
   * 直连失败时交回宿主转发，行为和以前一致。
   */
  async function pumpDirectAudio(controller, generation) {
    if (!state.directVideoUrl.endsWith('/stream.bin')) return
    const url = `${state.directVideoUrl.slice(0, -'/stream.bin'.length)}/audio.bin`
    while (generation === state.generation) {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok || !response.body) throw new Error(`音频直连失败（${response.status}）`)
        if (generation !== state.generation) return
        // 端点接通即接管：设备静音时两边都没有数据，不会互相打架。
        state.audio.direct = true
        setAudioRelay(false)
        const reader = response.body.getReader()
        let buffer = new Uint8Array(0)
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (generation !== state.generation) return
          if (!value) continue
          // [u32 大端长度][s16le 交错 PCM]；这里的长度只算 PCM 字节。
          const merged = buffer.length ? concatBytes(buffer, value) : value
          let offset = 0
          while (merged.length - offset >= 4) {
            const size = (merged[offset] << 24) | (merged[offset + 1] << 16) | (merged[offset + 2] << 8) | merged[offset + 3]
            if (size < 1 || size > 1024 * 1024) { offset = -1; break }
            if (merged.length - offset < 4 + size) break
            pushPcm(merged.subarray(offset + 4, offset + 4 + size))
            offset += 4 + size
          }
          buffer = offset > 0 ? merged.subarray(offset) : (offset === 0 ? merged : new Uint8Array(0))
        }
      } catch (failure) {
        if (failure?.name === 'AbortError') return
        if (state.stopped || generation !== state.generation) return
      }
      // 掉线先交回宿主按需转发，稍后再试直连。
      state.audio.direct = false
      if (!state.stopped && generation === state.generation) setAudioRelay(true)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  /** 安卓独立 Worker 直连帧流（/frames.bin）：音视频与分辨率元数据统一绕开 DSH 宿主事件循环。 */
  async function pumpDirectFrames(controller, generation) {
    let directFaulted = false
    while (generation === state.generation) {
      try {
        const response = await fetch(state.directVideoUrl, { signal: controller.signal, cache: 'no-store' })
        if (!response.ok || !response.body) throw new Error(`直连流失败（${response.status}）`)
        if (generation !== state.generation) return
        const reader = response.body.getReader()
        const parser = new FrameParser()
        let recovered = false
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (generation !== state.generation) return
          if (!value) continue
          state.live.byteAt = Date.now()
          state.live.failures = 0
          if (!recovered) {
            recovered = true
            if (state.video.directNote) {
              state.video.directNote = false
              emit({ type: 'note', message: '' })
            }
          }
          for (const item of parser.push(value)) {
            if (item.kind === KIND.META) {
              let payload = {}
              try { payload = JSON.parse(new TextDecoder().decode(item.payload)) } catch {}
              if (payload.screen?.width > 0 && payload.screen?.height > 0) state.screen = payload.screen
              continue
            }
            if (item.kind === KIND.VIDEO) handleVideo(item.payload)
            else if (item.kind === KIND.AUDIO) handleAudio(item.payload)
          }
        }
      } catch (failure) {
        if (failure?.name === 'AbortError') return
        if (state.stopped || generation !== state.generation) return
        if (!directFaulted) {
          directFaulted = true
          state.video.directNote = true
          emit({ type: 'note', message: `画面直连失败：${failure?.message ?? '未知错误'}` })
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }

  function concatBytes(left, right) {
    const out = new Uint8Array(left.length + right.length)
    out.set(left)
    out.set(right, left.length)
    return out
  }

  function abortError() {
    const failure = new Error('Aborted')
    failure.name = 'AbortError'
    return failure
  }

  /** 关闭当前由主线程代开的宿主流。 */
  function closeHostStream(targetId) {
    const entry = state.hostStream
    if (!entry) return
    if (targetId !== undefined && entry.id !== targetId) return
    state.hostStream = null
    if (entry.closed) return
    entry.closed = true
    entry.cleanup?.()
    if (!entry.opened) {
      entry.reject(abortError())
    } else if (entry.controller) {
      try { entry.controller.close() } catch {}
    }
    emit({ type: 'host-stream-close', id: entry.id })
  }

  /** 打开宿主流：普通协议直连 fetch，自定义协议下的 Worker 委托主线程代开并按块转发。 */
  function openHostStream(url, signal) {
    if (!state.hostProxy) return fetch(url, { signal, cache: 'no-store' })
    if (signal?.aborted) return Promise.reject(abortError())
    closeHostStream()
    const id = ++state.hostStreamSeq
    return new Promise((resolve, reject) => {
      const entry = {
        id,
        resolve,
        reject,
        controller: null,
        opened: false,
        closed: false,
        cleanup: null
      }
      const onAbort = () => closeHostStream(id)
      signal?.addEventListener?.('abort', onAbort, { once: true })
      entry.cleanup = () => signal?.removeEventListener?.('abort', onAbort)
      state.hostStream = entry
      emit({ type: 'host-stream-open', id, url })
    })
  }

  async function pump(controller, generation) {
    const parser = new FrameParser()
    state.counter = { received: 0, at: Date.now() }
    // 建流阶段设置超时。
    const handshake = setTimeout(() => controller.abort(), 10000)
    try {
      const response = await openHostStream(state.streamUrl, controller.signal)
      clearTimeout(handshake)
      if (!response.ok || !response.body) throw new Error(`流连接失败（${response.status}）`)
      if (generation !== state.generation) return
      if (state.directVideoUrl) {
        const directPump = state.directVideoUrl.endsWith('/frames.bin')
          ? pumpDirectFrames(controller, generation)
          : pumpDirectVideo(controller, generation)
        directPump.catch(() => {})
      }
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        if (generation !== state.generation) return
        state.live.byteAt = Date.now()
        state.live.failures = 0
        for (const frame of parser.push(value)) {
          if (frame.kind === KIND.META) {
            let payload = {}
            try { payload = JSON.parse(new TextDecoder().decode(frame.payload)) } catch {}
            applyMeta(payload)
            continue
          }
          if (frame.kind === KIND.IMAGE) {
            await drawImage(frame.payload)
            continue
          }
          if (frame.kind === KIND.VIDEO) handleVideo(frame.payload)
          else if (frame.kind === KIND.AUDIO) handleAudio(frame.payload)
        }
        flushStats()
      }
    } catch (failure) {
      // 主动停止不计入失败次数。
      if (!state.stopped && generation === state.generation) {
        state.live.failures += 1
        if (failure.name !== 'AbortError') emit({ type: 'error', message: failure.message })
      }
    } finally {
      clearTimeout(handshake)
      // 连接中断时自动重连，连续失败达上限后停止。
      if (!state.stopped && generation === state.generation && state.live.failures < 8) {
        setTimeout(() => {
          if (!state.stopped && generation === state.generation) restart()
        }, 800)
      } else if (state.live.failures >= 8) {
        emit({ type: 'error', message: '画面连续中断，请点「重建画面」或重新连接' })
      }
    }
  }

  /** 看门狗：独立于读流循环检查链路状态。 */
  function tick() {
    if (state.stopped || !state.pageVisible || Date.now() < state.resumeUntil) return
    const live = state.live
    const now = Date.now()

    // 1) 8 秒收不到任何字节（含心跳）。
    if (live.byteAt > 0 && now - live.byteAt > 8000) {
      restartThrottled()
      return
    }
    if (live.byteAt === 0) return
    // 直连流存活期间定期上报统计，避免宿主事件循环繁忙时主线程看门狗误判失联。
    flushStats(now)

    // 2) 有帧送入解码器却长时间无输出。
    const feeding = live.feedAt > live.decodeAt
    if (!state.video.key && feeding && now - live.feedAt < 2000 && now - live.decodeAt > 2000) {
      closeDecoder()
      requestKeyframe(true)
      return
    }

    // 3) 关键帧超时：再请求两次，仍无关键帧则重连整条流。
    if (state.video.key && now - live.keyAt > 1500) {
      live.keyRetries += 1
      if (live.keyRetries > 2) {
        live.keyRetries = 0
        restartThrottled()
      } else {
        requestKeyframe(true)
      }
    }
  }

  // 两秒内不重复重连。
  function restartThrottled() {
    const now = Date.now()
    if (now - state.live.restartAt < 2000) return
    state.live.restartAt = now
    restart()
  }

  function restart() {
    state.controller?.abort()
    closeDecoder()
    resetAudio()
    state.audio.direct = false
    state.audio.directGeneration = -1
    state.stopped = false
    state.generation += 1
    const generation = state.generation
    const controller = new AbortController()
    state.controller = controller
    // 重连不重置节流窗口。
    state.live = {
      ...emptyLive(),
      restartAt: state.live.restartAt
    }
    pump(controller, generation).catch(() => {})
  }

  function open(message) {
    clearCanvas()
    state.streamUrl = message.streamUrl
    state.controlUrl = message.controlUrl ?? ''
    state.directVideoUrl = message.directVideoUrl || ''
    state.hostProxy = Boolean(message.hostProxy)
    // 新会话重新协商音频：上一次会话的失败/请求状态不能残留，
    // 否则本次会话永远不会重建音频解码器。
    state.audio.failed = false
    state.audio.requested = false
    state.audio.description = null
    state.audio.available = null
    state.audio.relay = false
    state.audio.directGeneration = -1
    state.audio.target = TARGET_MIN
    state.audio.floor = TARGET_MIN
    state.audio.lastUnderrun = 0
    state.audio.lastDecay = 0
    state.wireless = false
    state.streamRotation = false
    state.rotationHoldUntil = 0
    state.video.directNote = false
    state.video.renderMode = ''
    state.sizeReported = { width: 0, height: 0 }
    state.geometry = null
    if (!state.watchdog) state.watchdog = setInterval(tick, 1000)
    if (!state.decay) {
      // 稳定一段时间无欠载后，把目标缓冲缓慢降回安全下限。
      state.decay = setInterval(() => {
        const audio = state.audio
        const { min, decayMs } = audioBounds()
        const floor = Math.max(min, audio.floor)
        if (audio.target <= floor) return
        const now = Date.now()
        if (now - audio.lastUnderrun < decayMs || now - audio.lastDecay < decayMs) return
        audio.lastDecay = now
        audio.target = Math.max(floor, audio.target - 20)
        audio.port?.postMessage({ type: 'target', ms: audio.target })
      }, 5000)
    }
    restart()
  }

  function close() {
    state.stopped = true
    state.generation += 1
    if (state.video.present) {
      clearInterval(state.video.present)
      state.video.present = null
    }
    state.controller?.abort()
    state.controller = null
    closeHostStream()
    clearInterval(state.watchdog)
    state.watchdog = null
    clearInterval(state.decay)
    state.decay = null
    closeDecoder()
    resetAudio()
    state.audio.failed = false
    state.audio.requested = false
    state.audio.description = null
    state.audio.direct = false
    state.audio.relay = false
    state.audio.target = TARGET_MIN
    state.audio.floor = TARGET_MIN
    state.audio.lastUnderrun = 0
    state.audio.lastDecay = 0
    state.live = emptyLive()
    state.platform = null
    state.wireless = false
    state.rotation = 0
    state.rotationHoldUntil = 0
    state.streamRotation = false
    state.video.directNote = false
    state.video.renderMode = ''
    state.sizeReported = { width: 0, height: 0 }
    state.screen = null
    state.geometry = null
  }

  return {
    handle(message) {
      switch (message?.type) {
        case 'video-writable':
          attachVideoWritable(message.writable)
          break
        case 'open':
          open(message)
          break
        case 'close':
          close()
          break
        case 'reset':
          if (message.directVideoUrl !== undefined) state.directVideoUrl = message.directVideoUrl || ''
          if (!state.stopped) restart()
          break
        case 'audio-reset':
          resetAudio()
          break
        case 'mute':
          state.audio.muted = Boolean(message.muted)
          // 无论静音还是恢复都清空积压：静音后立刻安静，恢复时不播旧样本。
          resetAudio()
          break
        case 'audio-port':
          attachAudioPort(message.port)
          break
        case 'audio-denied':
          state.audio.failed = true
          break
        case 'host-stream-open-ok': {
          const entry = state.hostStream
          if (!entry || entry.id !== message.id || entry.closed || entry.opened) break
          const body = new ReadableStream({
            start(streamController) {
              entry.controller = streamController
            },
            cancel() {
              closeHostStream(entry.id)
            }
          })
          entry.opened = true
          entry.resolve({ ok: true, status: message.status ?? 200, body })
          break
        }
        case 'host-stream-chunk': {
          const entry = state.hostStream
          if (!entry || entry.id !== message.id || entry.closed || !entry.controller) break
          const chunk = message.chunk instanceof Uint8Array
            ? message.chunk
            : new Uint8Array(message.chunk)
          try { entry.controller.enqueue(chunk) } catch {}
          break
        }
        case 'host-stream-end': {
          const entry = state.hostStream
          if (!entry || entry.id !== message.id || entry.closed) break
          state.hostStream = null
          entry.closed = true
          entry.cleanup?.()
          if (entry.controller) {
            try { entry.controller.close() } catch {}
          }
          break
        }
        case 'host-stream-error': {
          const entry = state.hostStream
          if (!entry || entry.id !== message.id || entry.closed) break
          state.hostStream = null
          entry.closed = true
          entry.cleanup?.()
          if (!entry.opened) {
            if (Number.isFinite(message.status) && message.status > 0) {
              entry.resolve({ ok: false, status: message.status, body: null })
            } else {
              entry.reject(new Error(message.message || '流连接失败'))
            }
          } else if (entry.controller) {
            try { entry.controller.error(new Error(message.message || '流连接中断')) } catch {}
          }
          break
        }
        case 'viewport': {
          const vp = state.viewport
          const width = Number(message.width) || 0
          const height = Number(message.height) || 0
          const dpr = Number(message.dpr) || 1
          if (vp.width === width && vp.height === height && vp.dpr === dpr) break
          state.viewport = { width, height, dpr }
          // 显示尺寸变化后按新上限重算 backing，下一帧生效。
          if (state.geometry) resize(state.geometry.width, state.geometry.height)
          break
        }
        case 'page': {
          const visible = message.visible !== false
          if (!visible) {
            // 遮挡期间多囤一点音频，切回来时用缓冲盖住设备/音频线程恢复的空档。
            const { max } = audioBounds()
            state.audio.target = max
            state.audio.port?.postMessage({ type: 'target', ms: max })
          }
          if (visible && !state.pageVisible) {
            // 回到前台时解码器可能刚恢复输出，别把这段空档当成链路停滞。
            state.live.byteAt = state.live.feedAt = state.live.decodeAt = Date.now()
            state.resumeUntil = Date.now() + 2000
            // 丢掉遮挡期间积压的旧帧，直接把最新一帧画上去。
            const pending = state.video.pending
            while (pending.length > 1) {
              try { pending.shift().close() } catch {}
            }
            presentFrame()
            dropTrackQueue(1)
            state.video.trackWriteAt = 0
            pumpTrackFrame()
          }
          state.pageVisible = visible
          break
        }
        default:
          break
      }
    }
  }
}

    const STYLE_ID = 'easy-control-phone-css'
    const CSS = `
.dpm-panel {
  display: flex; flex-direction: column; gap: 8px; box-sizing: border-box;
  height: calc(100% - 16px); min-height: 0; margin: 8px; padding: 10px;
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.2));
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  font-family: var(--dsw-font-family, inherit); font-size: 12px; line-height: 18px;
  color: var(--dsw-alias-label-primary, inherit);
}
.dpm-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dpm-header { display: flex; flex-direction: column; gap: 6px; padding: 8px; flex: none;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.18));
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-markdown-code-block, rgba(127,127,127,0.04));
}
.dpm-subbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.dpm-seg { display: inline-flex; padding: 2px; gap: 2px; flex: none;
  border-radius: 9px; background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.1));
}
.dpm-seg__btn { border: 0; background: transparent; color: inherit; padding: 3px 10px; border-radius: 7px; font: inherit; cursor: pointer; opacity: .72; }
.dpm-seg__btn:disabled { cursor: not-allowed; opacity: .4; }
.dpm-seg__btn--active { background: var(--dsw-alias-bg-layer-1, #fff); opacity: 1; box-shadow: 0 1px 3px rgba(0,0,0,.12); font-weight: 600; }
.dpm-field { box-sizing: border-box; min-width: 0; height: 28px; padding: 0 8px; border-radius: 8px; font: inherit;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28));
  background: var(--dsw-alias-bg-layer-1, transparent); color: inherit; outline: none;
}
.dpm-field--compact { height: 24px; padding: 0 6px; font-size: 11px; }
.dpm-select { cursor: pointer; }
.dpm-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 10px;
  border-radius: 8px; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3));
  background: transparent; color: inherit; font: inherit; white-space: nowrap; cursor: pointer;
}
.dpm-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); }
.dpm-btn:disabled { opacity: .42; cursor: not-allowed; }
.dpm-btn--primary { background: var(--dsw-alias-brand-primary, #2563eb); border-color: transparent; color: #fff; font-weight: 600; }
.dpm-btn--primary:hover:not(:disabled) { background: var(--dsw-alias-brand-primary-hover, #1d4ed8); }
.dpm-btn--disconnect { color: var(--dsw-alias-danger, #d14343); border-color: rgba(209,67,67,.35); }
.dpm-btn--danger { color: var(--dsw-alias-danger, #d14343); border-color: rgba(209,67,67,.4); background: rgba(209,67,67,.08); }
.dpm-btn--danger:hover:not(:disabled) { background: rgba(209,67,67,.14); }
.dpm-btn--compact { height: 24px; padding: 0 7px; font-size: 11px; }
.dpm-btn--icon { width: 26px; padding: 0; }
.dpm-btn--active { color: var(--dsw-alias-brand-primary, #2563eb); border-color: currentColor; background: rgba(37,99,235,.08); }
.dpm-status { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
.dpm-status__dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: rgba(127,127,127,.55); }
.dpm-status__dot--live { background: #22c55e; box-shadow: 0 0 0 3px rgba(34,197,94,.15); }
.dpm-status__dot--busy { background: #f59e0b; }
.dpm-caption { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; opacity: .78; }
.dpm-caption--live { opacity: 1; font-weight: 500; }
.dpm-caption__meta { opacity: .6; font-weight: 400; }
.dpm-stream-ctrls { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.dpm-banner { padding: 7px 9px; border-radius: 9px; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.22)); background: rgba(127,127,127,.06); }
.dpm-note { color: var(--dsw-alias-label-secondary, inherit); }
.dpm-warn { color: #b45309; background: rgba(245,158,11,.1); border-color: rgba(245,158,11,.3); }
.dpm-error { color: var(--dsw-alias-danger, #d14343); background: rgba(209,67,67,.08); border-color: rgba(209,67,67,.3); }

.dpm-switcher { display: flex; flex-wrap: wrap; gap: 5px; flex: none; align-items: center; }
.dpm-switcher__label { opacity: .58; margin-right: 2px; white-space: nowrap; }
.dpm-switcher__chip { display: inline-flex; align-items: center; gap: 5px; height: 26px; max-width: 210px; padding: 0 9px;
  border-radius: 999px; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28));
  background: transparent; color: inherit; font: inherit; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dpm-switcher__chip--active { border-color: var(--dsw-alias-brand-primary, #2563eb); color: var(--dsw-alias-brand-primary, #2563eb); background: rgba(37,99,235,.09); font-weight: 600; }
.dpm-switcher__chip:disabled { cursor: default; }
.dpm-switcher__dot { width: 6px; height: 6px; border-radius: 50%; background: #22c55e; flex: none; }
.dpm-switcher__dot--idle { background: #f59e0b; }

.dpm-grid { min-height: 0; min-width: 0; }
.dpm-grid--single { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 380px; }
.dpm-grid--single .dpm-device-card { flex: 1 1 auto; width: 100%; min-height: 380px; }
.dpm-grid--single .dpm-device-card--resized { flex: 0 0 auto; align-self: flex-start; min-height: 0; }
.dpm-grid--multi { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 8px; align-content: start; }
.dpm-grid--multi .dpm-device-card { height: clamp(320px, 54vh, 660px); }
.dpm-grid--multi--resizable { display: flex; flex-wrap: wrap; align-items: flex-start; align-content: flex-start; flex: 1 1 auto; }
.dpm-grid--multi--resizable .dpm-device-card { flex: 1 1 300px; height: clamp(320px, 54vh, 660px); max-width: 100%; }
.dpm-grid--multi--resizable .dpm-device-card--resized { flex: 0 0 auto; height: auto; }
.dpm-device-card { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.25)); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.035));
  transition: border-color .15s ease, box-shadow .15s ease;
}
.dpm-device-card--resized { max-width: 100%; container-type: inline-size; }
.dpm-device-card--resizing { transition: none; }
.dpm-device-card--focused { border-color: var(--dsw-alias-brand-primary, #2563eb); box-shadow: 0 0 0 1px rgba(37,99,235,.28); }
.dpm-device-card__head { display: flex; align-items: center; gap: 6px; flex: none; min-height: 34px; padding: 4px 7px 4px 9px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.16)); cursor: pointer; user-select: none;
}
.dpm-device-card__title { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
.dpm-device-card__name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dpm-device-card__meta { opacity: .58; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11px; }
.dpm-device-card__badge { flex: none; font-size: 10px; line-height: 17px; padding: 0 6px; border-radius: 999px; color: var(--dsw-alias-brand-primary, #2563eb); background: rgba(37,99,235,.11); font-weight: 600; }
.dpm-device-card__actions { display: flex; align-items: center; gap: 4px; flex: none; }
.dpm-device-card__notice { flex: none; padding: 4px 9px; font-size: 11px; color: #b45309; background: rgba(245,158,11,.09); border-bottom: 0.5px solid rgba(245,158,11,.2); }
.dpm-device-card__notice--error { color: var(--dsw-alias-danger, #d14343); background: rgba(209,67,67,.08); }
.dpm-placeholder { align-items: center; justify-content: center; text-align: center; gap: 8px; padding: 24px 16px; }
.dpm-placeholder__title { font-size: 14px; font-weight: 600; }
.dpm-placeholder__desc { opacity: .7; max-width: 300px; }

.dpm-resize-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex: none;
  height: 22px; padding: 0 2px 0 9px; box-sizing: border-box; user-select: none;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.12));
  color: var(--dsw-alias-label-secondary, rgba(127,127,127,.72)); font-size: 10px; line-height: 18px;
}
.dpm-resize-bar__hint { opacity: .72; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dpm-resize-grip { display: inline-flex; align-items: center; justify-content: flex-end; flex: none;
  width: 30px; height: 22px; padding: 0 3px 0 0; margin: 0; box-sizing: border-box;
  border: 0; border-radius: 4px; background: transparent; color: inherit;
  cursor: nwse-resize; touch-action: none; outline: none;
}
.dpm-resize-grip::after { content: ''; display: block; width: 12px; height: 12px;
  background: linear-gradient(135deg,
    transparent 0 46%, currentColor 46% 52%,
    transparent 52% 63%, currentColor 63% 69%,
    transparent 69% 81%, currentColor 81% 87%, transparent 87%);
  opacity: .72;
}
.dpm-resize-grip:hover::after, .dpm-resize-grip:focus-visible::after { opacity: 1; }
.dpm-resize-grip:focus-visible, .dpm-resize-grip--active { outline: 1px solid var(--dsw-alias-brand-primary, #2563eb); background: rgba(37,99,235,.1); }
.dpm-resize-grip:hover { color: var(--dsw-alias-brand-primary, #2563eb); }
@container (max-width: 360px) {
  .dpm-device-card__meta { display: none; }
}

.dpm-stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; border-radius: 10px; background: #080a0f; outline: none; user-select: none; touch-action: none; }
.dpm-stage--empty { flex: 1 1 auto; min-height: 280px; }
.dpm-stage--running { background: #05070a; }
.dpm-stage--fullscreen { position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; z-index: 99999; border-radius: 0 !important; background: #000 !important; }
.dpm-exit { position: absolute; top: 12px; right: 12px; z-index: 10; background: rgba(15,18,25,.78); color: #fff; border-color: rgba(255,255,255,.24); backdrop-filter: blur(8px); }
.dpm-hint { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
.dpm-empty-device { display: flex; flex-direction: column; align-items: center; gap: 9px; max-width: 310px; text-align: center; color: var(--dsw-alias-label-secondary, inherit); }
.dpm-empty-device__notch { display: none; }
.dpm-empty-device__badge { display: inline-flex; padding: 9px; border-radius: 12px; background: rgba(127,127,127,.1); opacity: .75; }
.dpm-empty-device__badge--ready { color: #16a34a; background: rgba(34,197,94,.1); opacity: 1; }
.dpm-empty-device__badge--warn { color: #d97706; background: rgba(245,158,11,.12); opacity: 1; }
.dpm-empty-device__text { line-height: 1.55; }
.dpm-empty-device__bar { display: none; }

.dpm-history { display: flex; flex-direction: column; gap: 6px; flex: none; min-width: 0; margin-top: 2px; padding-top: 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.18)); }
.dpm-history--collapsed { gap: 4px; padding-top: 6px; }
.dpm-history--collapsed .dpm-history__filters, .dpm-history--collapsed .dpm-history__list, .dpm-history--collapsed .dpm-history__empty { display: none; }
.dpm-history--dragging { user-select: none; -webkit-user-select: none; }
.dpm-history__grip { display: flex; align-items: center; justify-content: center; flex: none; width: 100%; height: 18px; margin: -2px 0 -4px; padding: 0;
  border: 0; border-radius: 6px; background: transparent; color: inherit; cursor: row-resize; touch-action: none; user-select: none; -webkit-user-select: none; outline: none; }
.dpm-history__grip::before { content: ''; display: block; width: 34px; height: 4px; border-radius: 999px; background: rgba(127,127,127,.45); transition: background .12s ease, width .12s ease; }
.dpm-history__grip:hover::before, .dpm-history__grip:focus-visible::before, .dpm-history--dragging .dpm-history__grip::before { width: 46px; background: var(--dsw-alias-brand-primary, #2563eb); }
.dpm-history__grip:focus-visible { outline: 1px solid var(--dsw-alias-brand-primary, #2563eb); outline-offset: -3px; background: rgba(37,99,235,.08); }
.dpm-history__head { display: flex; align-items: center; gap: 4px; min-width: 0; flex-wrap: nowrap; }
.dpm-history__toggle { flex: none; width: 24px; height: 24px; padding: 0; }
.dpm-history__title { flex: 1 1 auto; min-width: 0; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dpm-history__actions { display: flex; align-items: center; gap: 4px; flex: none; }
.dpm-history__actions .dpm-btn { height: 24px; padding: 0 7px; font-size: 11px; }
.dpm-history__clear:not(:disabled):hover { color: var(--dsw-alias-danger, #d14343); border-color: rgba(209,67,67,.35); }
.dpm-history__clear--active { color: var(--dsw-alias-danger, #d14343); border-color: rgba(209,67,67,.4); background: rgba(209,67,67,.08); }
.dpm-history__confirm { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; padding: 5px 7px; border-radius: 8px;
  border: 0.5px solid rgba(209,67,67,.28); background: rgba(209,67,67,.06); font-size: 11px; line-height: 16px; }
.dpm-history__confirm-text { flex: 1 1 100%; min-width: 0; color: var(--dsw-alias-label-secondary, inherit); }
.dpm-history__confirm-btn { flex: 1 1 auto; height: 24px; padding: 0 8px; font-size: 11px; }
.dpm-history__filters { display: flex; flex-wrap: wrap; gap: 6px; }
.dpm-history__filters .dpm-field { flex: 1 1 120px; }
.dpm-history__list { display: flex; flex-direction: column; gap: 4px; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; margin: 0; padding: 0; list-style: none; }
.dpm-history__row { display: grid; grid-template-columns: 62px 1fr auto; align-items: baseline; gap: 6px; padding: 4px 6px;
  border-radius: 6px; background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.035)); }
.dpm-history__time { opacity: .72; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dpm-history__action { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dpm-history__action { display: flex; align-items: baseline; gap: 4px; }
.dpm-history__label { flex: none; white-space: nowrap; }
.dpm-history__badge { flex: none; padding: 0 4px; border-radius: 4px; font-size: 10px; line-height: 16px; background: rgba(127,127,127,.14); opacity: .9; }
.dpm-history__badge--adb { color: #2563eb; background: rgba(37,99,235,.12); }
.dpm-history__badge--manual { color: #7c3aed; background: rgba(124,58,237,.12); }
.dpm-history__badge--readonly { color: #0f766e; background: rgba(15,118,110,.12); }
.dpm-history__badge--connection { color: #b45309; background: rgba(180,83,9,.12); }
.dpm-history__summary { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .68; font-size: 11px; }
.dpm-history__device { opacity: .72; font-size: 11px; text-align: right; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dpm-history__empty { opacity: .72; padding: 6px 4px; }
.dpm-settings { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; }
.dpm-settings__head { font-weight: 600; font-size: 14px; }
.dpm-settings-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.18)); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.035)); cursor: pointer; }
.dpm-settings-row__text { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dpm-settings-row__title { font-size: 13px; font-weight: 600; }
.dpm-settings-row__desc { font-size: 12px; line-height: 18px; opacity: .78; }
.dpm-settings-toggle { flex: none; width: 34px; height: 18px; accent-color: var(--dsw-alias-brand-primary, #2563eb); cursor: pointer; }
.dpm-settings-toggle:disabled { cursor: not-allowed; opacity: .5; }
.dpm-settings__msg { font-size: 12px; color: var(--dsw-alias-label-secondary, inherit); }
/* 底部工具栏：全部按钮进入同一条按内容定宽、可换行的紧凑流；组容器不生成盒子，只保留 DOM 分组语义与顺序。 */
.dpm-toolbar { display: flex; flex-wrap: wrap; align-items: center; align-content: flex-start; gap: 5px 3px; min-width: 0; flex: none; }
.dpm-nav-bar, .dpm-tools, .dpm-tools__row, .dpm-tools__group, .dpm-wire { display: contents; }
/* 按钮自然宽为主，行内余宽可适度伸展但封顶 104px；min-width 保证文字与图标不被压缩裁切。水平内边距 4px、图标文字间距 3px 让两平台的长标签在宽档一行、中档两行均衡排布。 */
.dpm-toolbar .dpm-btn { flex: 1 1 auto; box-sizing: border-box; min-width: max-content; max-width: 104px; height: 30px; padding: 0 4px; gap: 3px; justify-content: center; }
.dpm-toolbar .dpm-wire .dpm-btn { font-size: 11px; }
/* 组尾额外留 5px（叠加列间距共 8px），组内保持 3px；连接管理是最后一组，其末按钮右侧不再留无视觉作用的额外间距；末行零散按钮受 max-width 约束，不会被撑成整行巨按钮。 */
.dpm-nav-bar > .dpm-btn:last-child, .dpm-tools__group--volume > .dpm-btn:last-child, .dpm-tools__group--view > .dpm-btn:last-child, .dpm-tools__group--system > .dpm-btn:last-child { margin-right: 5px; }
.dpm-pair { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 10px; border: 0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,.2)); background: rgba(127,127,127,.04); }
    /* 共享操作台的跨入口提示与内嵌主机的附加规则；侧栏 .dpm-panel 原尺寸规则不变。 */
    .dpm-panel--embedded { height: min(760px, calc(100vh - 120px)); min-height: 500px; margin: 0; background: var(--dsw-alias-bg-layer-1, transparent); }
    .dpm-mirror { display: flex; align-items: center; justify-content: space-between; gap: 6px 10px; flex-wrap: wrap; }
    .dpm-mirror__text { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; }
    .dpm-remote-card { justify-content: center; align-items: center; padding: 24px 18px; border-style: dashed; }
    .dpm-remote-card__inner { display: flex; flex-direction: column; align-items: center; gap: 8px; max-width: 390px; text-align: center; }
    .dpm-remote-card__title { font-size: 14px; font-weight: 620; }
    .dpm-remote-card__desc { color: var(--dsw-alias-label-secondary, inherit); line-height: 1.65; overflow-wrap: anywhere; }
    @media (max-width: 900px) {
      .dpm-panel--embedded { height: min(720px, calc(100vh - 96px)); min-height: 460px; padding: 9px; }
    }
    /* ===== 易控 · 设备与操作中心（所有规则仅作用于 .ecp-center 前缀内） ===== */
    .ecp-center {
      --ecp-brand: var(--dsw-alias-brand-primary, #4d6bfe);
      --ecp-brand-hover: var(--dsw-alias-brand-primary-hover, #4059e0);
      --ecp-canvas: var(--dsw-alias-bg-base, #f7f8fb);
      --ecp-surface: var(--dsw-alias-bg-layer-1, #ffffff);
      --ecp-text: var(--dsw-alias-label-primary, #1c2434);
      --ecp-text-2: var(--dsw-alias-label-secondary, #566176);
      --ecp-text-3: var(--dsw-alias-label-tertiary, #7f8a9c);
      --ecp-border: var(--dsw-alias-border-l2, rgba(127, 137, 155, 0.24));
      --ecp-border-strong: var(--dsw-alias-border-l3, rgba(127, 137, 155, 0.38));
      --ecp-hover: var(--dsw-alias-interactive-bg-hover, rgba(127, 137, 155, 0.1));
      --ecp-ok: var(--dsw-alias-state-success-primary, #178a5b);
      --ecp-warn: var(--dsw-alias-state-warn-primary, #a8660a);
      --ecp-danger: var(--dsw-alias-state-error-primary, #d14343);
      --ecp-radius: var(--dsw-radius-lg, 16px);
      position: relative;
      align-self: stretch;
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-width: 0;
      overflow: auto;
      background: var(--ecp-canvas);
      color: var(--ecp-text);
      font-family: inherit;
      font-size: 13px;
      line-height: 1.5;
      text-align: left;
      -webkit-font-smoothing: antialiased;
    }
    .ecp-center *, .ecp-center *::before, .ecp-center *::after { box-sizing: border-box; }
    .ecp-center__inner { width: 100%; max-width: 1120px; margin: 0 auto; padding: 36px clamp(20px, 4vw, 44px) 56px; display: flex; flex-direction: column; gap: 22px; }
    .ecp-center__header { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .ecp-center__identity { display: flex; align-items: center; gap: 14px; min-width: 0; }
    .ecp-center__logo { width: 46px; height: 46px; flex: none; display: grid; place-items: center; border-radius: 14px; color: var(--dsw-alias-label-on-color, #fff); background: var(--ecp-brand); box-shadow: 0 6px 16px -8px color-mix(in srgb, var(--ecp-brand) 70%, transparent); }
    .ecp-center__titles { min-width: 0; }
    .ecp-center__title { margin: 0; font-size: 26px; font-weight: 650; line-height: 1.25; letter-spacing: -0.02em; color: var(--ecp-text); }
    .ecp-center__subtitle { margin: 3px 0 0; font-size: 13px; color: var(--ecp-text-2); }
    .ecp-center__header-side { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .ecp-center__updated { font-size: 12px; color: var(--ecp-text-3); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .ecp-center__btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 36px; padding: 0 14px; border: 1px solid transparent; border-radius: 10px; font: inherit; font-size: 13px; font-weight: 560; line-height: 1.2; white-space: nowrap; cursor: pointer; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
    .ecp-center__btn--primary { color: var(--dsw-alias-label-on-color, #fff); background: var(--ecp-brand); }
    .ecp-center__btn--primary:hover { background: var(--ecp-brand-hover); }
    .ecp-center__btn--ghost { color: var(--ecp-text); background: var(--ecp-surface); border-color: var(--ecp-border); }
    .ecp-center__btn--ghost:hover { background: var(--ecp-hover); border-color: var(--ecp-border-strong); }
    .ecp-center__btn--quiet { min-height: 32px; padding: 0 12px; color: var(--ecp-text-2); background: transparent; border-color: var(--ecp-border); font-size: 12.5px; }
    .ecp-center__btn--quiet:hover { color: var(--ecp-text); background: var(--ecp-hover); }
    .ecp-center__btn:disabled { opacity: 0.58; cursor: default; }
    .ecp-center__btn:focus-visible, .ecp-center__filter:focus-visible, .ecp-center__link-btn:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--ecp-brand)); outline-offset: 2px; }
    .ecp-center__spin { animation: ecp-center-spin 0.9s linear infinite; }
    @keyframes ecp-center-spin { to { transform: rotate(360deg); } }
    .ecp-center__summary { display: flex; align-items: center; justify-content: space-between; gap: 12px 24px; flex-wrap: wrap; padding: 15px 20px; border: 1px solid var(--ecp-border); border-radius: var(--ecp-radius); background: var(--ecp-surface); }
    .ecp-center__summary-main { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .ecp-center__summary-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--ecp-ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--ecp-ok) 14%, transparent); }
    .ecp-center__summary-dot[data-idle="true"] { background: var(--ecp-text-3); box-shadow: 0 0 0 4px color-mix(in srgb, var(--ecp-text-3) 14%, transparent); }
    .ecp-center__summary-text { min-width: 0; font-size: 14px; font-weight: 580; line-height: 1.5; color: var(--ecp-text); overflow-wrap: anywhere; }
    .ecp-center__metrics { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ecp-center__metric { display: inline-flex; align-items: baseline; gap: 5px; padding: 4px 11px; border-radius: 999px; background: color-mix(in srgb, var(--ecp-text) 5%, transparent); font-size: 12px; color: var(--ecp-text-2); white-space: nowrap; }
    .ecp-center__metric strong { font-size: 13.5px; font-weight: 650; color: var(--ecp-text); font-variant-numeric: tabular-nums; }
    .ecp-center__metrics-divider { width: 1px; height: 16px; background: var(--ecp-border); }
    .ecp-center__alert { display: flex; align-items: flex-start; gap: 9px; padding: 11px 13px; border: 1px solid color-mix(in srgb, var(--ecp-danger) 30%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--ecp-danger) 7%, transparent); color: var(--ecp-text); font-size: 12.5px; line-height: 1.55; overflow-wrap: anywhere; }
    .ecp-center__alert[data-tone="warn"] { border-color: color-mix(in srgb, var(--ecp-warn) 30%, transparent); background: color-mix(in srgb, var(--ecp-warn) 8%, transparent); }
    .ecp-center__alert-icon { flex: none; margin-top: 1px; color: var(--ecp-danger); }
    .ecp-center__alert[data-tone="warn"] .ecp-center__alert-icon { color: var(--ecp-warn); }
    .ecp-center__alert-text { flex: 1 1 auto; min-width: 0; }
    .ecp-center__link-btn { appearance: none; border: 0; border-radius: 4px; padding: 1px 4px; margin: -1px -4px; background: transparent; color: var(--ecp-brand); font: inherit; font-weight: 600; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; white-space: nowrap; }
    .ecp-center__link-btn:hover { color: var(--ecp-brand-hover); }
    .ecp-center__grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 22px; align-items: start; }
    .ecp-center__column { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .ecp-center__section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 0 2px; min-height: 30px; }
    .ecp-center__section-title { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.005em; color: var(--ecp-text); }
    .ecp-center__section-count { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 7px; border-radius: 999px; background: color-mix(in srgb, var(--ecp-text) 6%, transparent); font-size: 11.5px; font-weight: 600; color: var(--ecp-text-2); font-variant-numeric: tabular-nums; }
    .ecp-center__section-action { appearance: none; display: inline-flex; align-items: center; gap: 5px; border: 0; border-radius: 8px; padding: 5px 8px; margin-right: -6px; background: transparent; color: var(--ecp-text-2); font: inherit; font-size: 12.5px; font-weight: 560; cursor: pointer; }
    .ecp-center__section-action:hover { color: var(--ecp-brand); background: color-mix(in srgb, var(--ecp-brand) 8%, transparent); }
    .ecp-center__section-action:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--ecp-brand)); outline-offset: 2px; }
    .ecp-center__devices { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
    .ecp-center__device { display: flex; flex-direction: column; gap: 14px; padding: 18px; border: 1px solid var(--ecp-border); border-radius: var(--ecp-radius); background: var(--ecp-surface); min-width: 0; transition: border-color 0.15s ease; }
    .ecp-center__device:hover { border-color: var(--ecp-border-strong); }
    .ecp-center__device-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; min-width: 0; }
    .ecp-center__device-id { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .ecp-center__platform { width: 38px; height: 38px; flex: none; display: grid; place-items: center; border-radius: 12px; color: var(--ecp-text-2); background: color-mix(in srgb, var(--ecp-text) 6%, transparent); }
    .ecp-center__device-copy { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .ecp-center__device-name { margin: 0; font-size: 14.5px; font-weight: 620; line-height: 1.4; color: var(--ecp-text); overflow-wrap: anywhere; }
    .ecp-center__device-meta { font-size: 12px; line-height: 1.5; color: var(--ecp-text-3); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
    .ecp-center__status { flex: none; display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; background: color-mix(in srgb, var(--ecp-text-3) 12%, transparent); color: var(--ecp-text-2); font-size: 11.5px; font-weight: 600; line-height: 1.5; white-space: nowrap; }
    .ecp-center__status::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
    .ecp-center__status[data-tone="ok"] { color: var(--ecp-ok); background: color-mix(in srgb, var(--ecp-ok) 10%, transparent); }
    .ecp-center__status[data-tone="brand"] { color: var(--ecp-brand); background: color-mix(in srgb, var(--ecp-brand) 10%, transparent); }
    .ecp-center__status[data-tone="warn"] { color: var(--ecp-warn); background: color-mix(in srgb, var(--ecp-warn) 11%, transparent); }
    .ecp-center__status[data-tone="danger"] { color: var(--ecp-danger); background: color-mix(in srgb, var(--ecp-danger) 10%, transparent); }
    .ecp-center__device-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ecp-center__device-actions .ecp-center__btn { min-width: 0; }
    .ecp-center__history { border: 1px solid var(--ecp-border); border-radius: var(--ecp-radius); background: var(--ecp-surface); overflow: hidden; min-width: 0; }
    .ecp-center__history-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 16px; border-bottom: 1px solid var(--ecp-border); }
    .ecp-center__filters { display: inline-flex; gap: 2px; padding: 3px; border-radius: 10px; background: color-mix(in srgb, var(--ecp-text) 5%, transparent); }
    .ecp-center__filter { appearance: none; border: 0; border-radius: 8px; padding: 4px 13px; min-height: 28px; background: transparent; color: var(--ecp-text-2); font: inherit; font-size: 12px; font-weight: 570; cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease; }
    .ecp-center__filter:hover { color: var(--ecp-text); }
    .ecp-center__filter[aria-pressed="true"] { background: var(--ecp-surface); color: var(--ecp-text); box-shadow: 0 1px 2px rgba(15, 23, 42, 0.10); }
    .ecp-center__history-hint { font-size: 12px; color: var(--ecp-text-3); white-space: nowrap; }
    .ecp-center__entries { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
    .ecp-center__entry { display: grid; grid-template-columns: 62px 16px minmax(0, 1fr) auto; align-items: start; gap: 10px; padding: 13px 16px; border-bottom: 1px solid var(--ecp-border); min-width: 0; }
    .ecp-center__entry:last-child { border-bottom: 0; }
    .ecp-center__entry-time { padding-top: 1px; font-size: 12px; line-height: 1.65; color: var(--ecp-text-3); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .ecp-center__entry-marker { display: flex; justify-content: center; padding-top: 7px; }
    .ecp-center__entry-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ecp-ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ecp-ok) 13%, transparent); }
    .ecp-center__entry[data-tone="danger"] .ecp-center__entry-dot { background: var(--ecp-danger); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ecp-danger) 13%, transparent); }
    .ecp-center__entry[data-tone="warn"] .ecp-center__entry-dot { background: var(--ecp-warn); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ecp-warn) 14%, transparent); }
    .ecp-center__entry-body { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .ecp-center__entry-action { font-size: 13.5px; font-weight: 590; line-height: 1.55; color: var(--ecp-text); overflow-wrap: anywhere; }
    .ecp-center__entry-meta { font-size: 12px; line-height: 1.55; color: var(--ecp-text-2); overflow-wrap: anywhere; }
    .ecp-center__entry-summary { display: block; margin-top: 1px; color: var(--ecp-text-3); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
    .ecp-center__result { margin-top: 1px; padding: 1px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 620; line-height: 1.65; white-space: nowrap; color: var(--ecp-ok); background: color-mix(in srgb, var(--ecp-ok) 10%, transparent); }
    .ecp-center__entry[data-tone="danger"] .ecp-center__result { color: var(--ecp-danger); background: color-mix(in srgb, var(--ecp-danger) 10%, transparent); }
    .ecp-center__entry[data-tone="warn"] .ecp-center__result { color: var(--ecp-warn); background: color-mix(in srgb, var(--ecp-warn) 11%, transparent); }
    .ecp-center__history-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; padding: 11px 16px; border-top: 1px solid var(--ecp-border); }
    .ecp-center__history-count { font-size: 12px; color: var(--ecp-text-3); font-variant-numeric: tabular-nums; }
    .ecp-center__history-foot .ecp-center__btn { min-height: 30px; padding: 0 11px; font-size: 12px; }
    .ecp-center__state { display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 34px 20px; text-align: center; }
    .ecp-center__state--panel { border: 1px dashed var(--ecp-border-strong); border-radius: var(--ecp-radius); background: var(--ecp-surface); }
    .ecp-center__state-icon { width: 42px; height: 42px; display: grid; place-items: center; margin-bottom: 4px; border-radius: 13px; color: var(--ecp-text-3); background: color-mix(in srgb, var(--ecp-text) 6%, transparent); }
    .ecp-center__state-title { margin: 0; font-size: 13.5px; font-weight: 620; line-height: 1.5; color: var(--ecp-text); }
    .ecp-center__state-desc { margin: 0; max-width: 360px; font-size: 12.5px; line-height: 1.65; color: var(--ecp-text-2); overflow-wrap: anywhere; }
    .ecp-center__state-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 9px; }
    .ecp-center__history .ecp-center__alert { margin: 12px 16px; }
    .ecp-center__skeleton { display: flex; flex-direction: column; gap: 12px; }
    .ecp-center__skeleton-card { height: 122px; border: 1px solid var(--ecp-border); border-radius: var(--ecp-radius); background: var(--ecp-surface); }
    .ecp-center__skeleton-line { height: 13px; border-radius: 6px; background: color-mix(in srgb, var(--ecp-text) 7%, transparent); }
    .ecp-center__skeleton-row { display: flex; align-items: center; gap: 12px; padding: 16px; border-bottom: 1px solid var(--ecp-border); }
    .ecp-center__skeleton-row:last-child { border-bottom: 0; }
    .ecp-center__skeleton-row .ecp-center__skeleton-line:first-child { width: 50px; flex: none; }
    .ecp-center__skeleton-row .ecp-center__skeleton-line:last-child { flex: 1 1 auto; }
    .ecp-center__sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    @media (max-width: 900px) {
      .ecp-center__grid { grid-template-columns: minmax(0, 1fr); gap: 22px; }
      .ecp-center__devices { gap: 10px; }
      .ecp-center__device { padding: 16px; }
    }
    @media (max-width: 560px) {
      .ecp-center__inner { padding: 24px 16px 40px; gap: 18px; }
      .ecp-center__logo { width: 42px; height: 42px; border-radius: 13px; }
      .ecp-center__title { font-size: 22px; }
      .ecp-center__summary { padding: 13px 15px; gap: 10px 16px; }
      .ecp-center__history-bar { padding: 11px 13px; }
      .ecp-center__entry { grid-template-columns: 56px 14px minmax(0, 1fr); gap: 8px; padding: 12px 13px; }
      .ecp-center__result { grid-column: 3; justify-self: start; }
      .ecp-center__history-foot { padding: 11px 13px; }
    }
    .ecp-center__workspace { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
    .ecp-center__workspace-head { display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; flex-wrap: wrap; min-width: 0; }
    .ecp-center__workspace-titles { display: flex; align-items: baseline; gap: 6px 12px; flex-wrap: wrap; min-width: 0; }
    .ecp-center__workspace-hint { font-size: 12px; line-height: 1.6; color: var(--ecp-text-3); overflow-wrap: anywhere; }
    .ecp-center__workspace-view { min-width: 0; }
    @media (prefers-reduced-motion: reduce) {
      .ecp-center__spin { animation: none; }
      .ecp-center__btn, .ecp-center__device, .ecp-center__filter { transition: none; }
    }

/* === 共享工作台：入口只有框架，持久运行层填满真实剩余空间 === */
.dpm-panel { container-type: inline-size; container-name: dpm-panel; gap: 10px; }
.dpm-row { flex-wrap: wrap; }
.dpm-caption { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.dpm-header .dpm-select { min-width: min(180px, 100%); }
.dpm-stream-ctrls { flex: 1 1 auto; justify-content: flex-end; }
.dpm-switcher__chip { height: auto; min-height: 26px; padding-block: 3px; max-width: 100%; white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; text-align: left; }
.dpm-switcher__chip > span:last-child { min-width: 0; }
.dpm-banner { overflow-wrap: anywhere; }
.dpm-workbench { display: flex; flex-direction: column; gap: 8px; flex: 1 0 auto; min-width: 0; }
.dpm-stage-area { display: flex; flex-direction: column; gap: 8px; flex: 1 1 auto; min-height: 0; min-width: 0; }
.dpm-runtime-anchor { display: flex; flex: 1 1 auto; min-height: 180px; min-width: 0; }
.dpm-runtime-root { display: contents; }
.dpm-runtime-layer { flex: 1 1 auto; min-height: 0; min-width: 0; }
.dpm-grid--single { min-height: 0; }
.dpm-grid--single .dpm-device-card { min-height: 0; }
.dpm-stage-area > .dpm-grid, .dpm-stage-area > .dpm-runtime-anchor > .dpm-runtime-root > .dpm-grid { flex: 1 1 auto; min-height: 0; min-width: 0; }
.dpm-stage-area .dpm-grid--multi { overflow-y: auto; overscroll-behavior: contain; align-content: start; scrollbar-width: thin; }
.dpm-stage--empty { min-height: 180px; }
.dpm-toolbar { gap: 6px 4px; align-content: flex-start; }
.dpm-toolbar .dpm-btn { flex: 1 1 auto; min-width: min(100%, 56px); max-width: 112px; height: auto; min-height: 30px; padding: 4px 5px; line-height: 1.25; white-space: normal; overflow-wrap: anywhere; }
.dpm-toolbar .dpm-btn > span { min-width: 0; }
.dpm-resize-bar { height: auto; min-height: 22px; }
.dpm-resize-bar__hint { line-height: 1.35; white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.dpm-pair .dpm-row { flex-wrap: wrap; }
.dpm-pair .dpm-field { flex: 1 1 130px; width: auto; min-width: 0; max-width: 100%; }
.dpm-pair .dpm-btn { flex: none; }
.dpm-panel--embedded { width: 100%; height: 100%; min-height: 0; margin: 0; padding: clamp(10px, 1.2vw, 15px); }
/* 快捷操作统一在舞台上方横向排布；换行只增加行高并顺序下推后续区域。 */
.dpm-quickbar { container-type: inline-size; container-name: dpm-quickbar; display: flex; flex-direction: column; gap: 6px; flex: none; min-width: 0; max-width: 100%; }
/* 12 个快捷动作按 2/4/6/12 列均分，避免宽屏只剩一个孤行按钮，也不压缩裁切文字。 */
.dpm-quickbar > .dpm-toolbar { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: stretch; gap: 6px 4px; width: 100%; min-width: 0; }
@container dpm-quickbar (min-width: 250px) { .dpm-quickbar > .dpm-toolbar { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@container dpm-quickbar (min-width: 440px) { .dpm-quickbar > .dpm-toolbar { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
@container dpm-quickbar (min-width: 836px) { .dpm-quickbar > .dpm-toolbar { grid-template-columns: repeat(12, minmax(0, 1fr)); } }
.dpm-toolbar .dpm-btn { flex: initial; width: 100%; max-width: none; min-width: 0; min-height: 32px; height: auto; padding: 4px 3px; gap: 3px; font-size: 11.5px; line-height: 1.25; white-space: normal; overflow-wrap: anywhere; text-align: center; }
.dpm-toolbar .dpm-btn > span { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 380px) { .dpm-quickbar > .dpm-toolbar { gap: 5px 4px; } .dpm-toolbar .dpm-btn { padding-inline: 3px; gap: 3px; } }

/* === 易控中心：宽桌面为全高工作站，其余宽度工作区优先 === */
.ecp-center { container-type: inline-size; container-name: ecp-center; }
.ecp-center__inner { max-width: 1560px; padding: 16px clamp(16px, 2.2vw, 32px) 24px; gap: 12px; }
.ecp-center__header { gap: 8px 14px; }
.ecp-center__summary { padding: 10px 16px; }
.ecp-center__logo { width: 38px; height: 38px; border-radius: 11px; }
.ecp-center__title { font-size: 23px; }
.ecp-center__workspace { gap: 8px; min-height: 0; }
.ecp-center__workspace-head { min-height: 26px; }
.ecp-center__workspace-view { display: flex; flex: 1 1 auto; min-height: 0; min-width: 0; }
.ecp-center__workspace-view > .dpm-panel { flex: 1 1 auto; }
.ecp-center__column { min-width: 0; }
@container ecp-center (max-width: 1119px) {
  .ecp-center__workspace-view { flex: none; height: clamp(460px, calc(100dvh - 194px), 820px); }
}
@container ecp-center (min-width: 1120px) {
  .ecp-center { overflow: hidden; }
  .ecp-center__inner { height: 100%; min-height: 0; padding-top: 14px; padding-bottom: 16px; display: grid; grid-template-columns: minmax(260px, 292px) minmax(0, 1fr); grid-template-rows: auto auto minmax(0, 1fr); column-gap: 16px; row-gap: 10px; }
  .ecp-center__header { grid-column: 1 / -1; grid-row: 1; }
  .ecp-center__summary { grid-column: 1 / -1; grid-row: 2; }
  .ecp-center__workspace { grid-column: 2; grid-row: 3; height: 100%; min-height: 0; }
  .ecp-center__grid { grid-column: 1; grid-row: 3; display: flex; flex-direction: column; gap: 10px; min-height: 0; min-width: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding-right: 3px; align-items: stretch; }
  .ecp-center__devices { gap: 8px; }
  .ecp-center__device { gap: 8px; padding: 11px 12px; }
  .ecp-center__column { flex: none; min-width: 0; }
}
/* === 语义主题与交互状态：浅/深色均由同一组令牌驱动，文字不再叠加透明度 === */
.dpm-panel, .ecp-center {
  color-scheme: light dark;
  --dpm-text: var(--dsw-alias-label-primary, light-dark(#1c2434, #f2f5fa));
  --dpm-text-2: var(--dsw-alias-label-secondary, light-dark(#465366, #c8d1df));
  --dpm-text-3: var(--dsw-alias-label-tertiary, light-dark(#566579, #aeb9c9));
  --dpm-text-disabled: light-dark(#566170, #a9b3c2);
  --dpm-surface: var(--dsw-alias-bg-layer-1, light-dark(#ffffff, #1b1e25));
  --dpm-surface-2: var(--dsw-alias-bg-layer-2, light-dark(#f1f4f8, #262b35));
  --dpm-canvas: var(--dsw-alias-bg-base, light-dark(#f7f8fb, #12151a));
  --dpm-field-bg: light-dark(#ffffff, #171b22);
  --dpm-hover: light-dark(rgba(29, 78, 216, .07), rgba(157, 184, 255, .13));
  --dpm-border: var(--dsw-alias-border-l2, light-dark(#b7c1cf, #4a5567));
  --dpm-border-strong: var(--dsw-alias-border-l3, light-dark(#8795a8, #68768c));
  --dpm-disabled-bg: light-dark(#eef1f5, #252a33);
  --dpm-disabled-border: light-dark(#c6ced9, #495363);
  --dpm-accent-text: light-dark(#1d4ed8, #a8c3ff);
  --dpm-accent-weak: light-dark(rgba(29, 78, 216, .10), rgba(135, 169, 255, .16));
  --dpm-primary-bg: light-dark(#1d4ed8, #2d5cdf);
  --dpm-primary-hover: light-dark(#1e40af, #244bb8);
  --dpm-on-primary: #ffffff;
  --dpm-focus: var(--dsw-focus-ring-color, light-dark(#1d4ed8, #b8d0ff));
  --dpm-ok-text: light-dark(#166534, #7ee2a8);
  --dpm-warn-text: light-dark(#82450a, #ffd18a);
  --dpm-danger-text: light-dark(#b42318, #ff9da4);
  --dpm-violet-text: light-dark(#5b21b6, #cdb8ff);
  --dpm-teal-text: light-dark(#0f5f59, #72e0d0);
}
.ecp-center { --ecp-canvas: var(--dpm-canvas); --ecp-surface: var(--dpm-surface); --ecp-text: var(--dpm-text); --ecp-text-2: var(--dpm-text-2); --ecp-text-3: var(--dpm-text-3); --ecp-border: var(--dpm-border); --ecp-border-strong: var(--dpm-border-strong); --ecp-hover: var(--dpm-hover); --ecp-ok: var(--dpm-ok-text); --ecp-warn: var(--dpm-warn-text); --ecp-danger: var(--dpm-danger-text); color: var(--dpm-text); background: var(--dpm-canvas); }
.dpm-panel { color: var(--dpm-text); background: var(--dpm-surface); border-color: var(--dpm-border); }
.dpm-header { background: var(--dpm-surface-2); border-color: var(--dpm-border); }
.dpm-banner { color: var(--dpm-text-2); background: var(--dpm-surface-2); border-color: var(--dpm-border); }
.dpm-note { color: var(--dpm-text-2); }
.dpm-warn, .dpm-device-card__notice { color: var(--dpm-warn-text); background: color-mix(in srgb, var(--dpm-warn-text) 12%, transparent); border-color: color-mix(in srgb, var(--dpm-warn-text) 38%, transparent); }
.dpm-error, .dpm-device-card__notice--error { color: var(--dpm-danger-text); background: color-mix(in srgb, var(--dpm-danger-text) 11%, transparent); border-color: color-mix(in srgb, var(--dpm-danger-text) 38%, transparent); }
.dpm-caption { color: var(--dpm-text-2); opacity: 1; }
.dpm-caption--live { color: var(--dpm-text); opacity: 1; }
.dpm-caption__meta, .dpm-device-card__meta, .dpm-device-card__meta *, .dpm-empty-device, .dpm-placeholder__desc, .dpm-resize-bar, .dpm-settings-row__desc, .dpm-settings__msg { color: var(--dpm-text-2); opacity: 1; }
.dpm-switcher__label { color: var(--dpm-text-2); opacity: 1; }
.dpm-switcher__chip { color: var(--dpm-text); border-color: var(--dpm-border-strong); background: transparent; opacity: 1; }
.dpm-switcher__chip:hover:not(:disabled) { background: var(--dpm-hover); border-color: var(--dpm-accent-text); }
.dpm-switcher__chip--active, .dpm-switcher__chip--active:hover:not(:disabled) { color: var(--dpm-accent-text); border-color: var(--dpm-accent-text); background: var(--dpm-accent-weak); }
.dpm-device-card { color: var(--dpm-text); background: var(--dpm-surface); border-color: var(--dpm-border); }
.dpm-device-card--focused { border-color: var(--dpm-accent-text); box-shadow: 0 0 0 1px color-mix(in srgb, var(--dpm-accent-text) 45%, transparent); }
.dpm-device-card__badge { color: var(--dpm-accent-text); background: var(--dpm-accent-weak); }
.dpm-device-card__meta, .dpm-device-card__meta * { color: var(--dpm-text-2); opacity: 1; }
.dpm-resize-bar__hint { color: var(--dpm-text-2); opacity: 1; }
.dpm-resize-grip { color: var(--dpm-text-2); }
.dpm-resize-grip::after { opacity: 1; }
.dpm-resize-grip:hover:not(:disabled) { color: var(--dpm-accent-text); }
.dpm-switcher__chip--active .dpm-switcher__dot { background: var(--dpm-ok-text); }
.dpm-empty-device__badge { opacity: 1; color: var(--dpm-text-2); background: var(--dpm-surface-2); }
.dpm-empty-device__badge--ready { color: var(--dpm-ok-text); background: color-mix(in srgb, var(--dpm-ok-text) 12%, transparent); }
.dpm-empty-device__badge--warn { color: var(--dpm-warn-text); background: color-mix(in srgb, var(--dpm-warn-text) 12%, transparent); }
.dpm-pair { background: var(--dpm-surface-2); border-color: var(--dpm-border); }
.dpm-remote-card__desc, .dpm-settings__msg { color: var(--dpm-text-2); }
.dpm-toolbar .dpm-btn { color: var(--dpm-text); border-color: var(--dpm-border-strong); background-color: var(--dpm-surface); }
.dpm-toolbar .dpm-btn:hover:not(:disabled) { color: var(--dpm-accent-text); border-color: var(--dpm-accent-text); background: var(--dpm-accent-weak); }
.dpm-btn { color: var(--dpm-text); border-color: var(--dpm-border-strong); background-color: transparent; opacity: 1; }
.dpm-btn:hover:not(:disabled) { color: var(--dpm-text); background: var(--dpm-hover); border-color: var(--dpm-accent-text); }
.dpm-btn--primary, .ecp-center__btn--primary { color: var(--dpm-on-primary); background: var(--dpm-primary-bg); border-color: transparent; }
.dpm-btn--primary:hover:not(:disabled), .ecp-center__btn--primary:hover:not(:disabled) { color: var(--dpm-on-primary); background: var(--dpm-primary-hover); border-color: transparent; }
.dpm-btn--disconnect, .dpm-btn--danger, .ecp-center__btn--danger { color: var(--dpm-danger-text); border-color: color-mix(in srgb, var(--dpm-danger-text) 55%, transparent); background: color-mix(in srgb, var(--dpm-danger-text) 10%, transparent); }
.dpm-btn--disconnect:hover:not(:disabled), .dpm-btn--danger:hover:not(:disabled) { color: var(--dpm-danger-text); border-color: var(--dpm-danger-text); background: color-mix(in srgb, var(--dpm-danger-text) 17%, transparent); }
.dpm-btn--active, .dpm-btn--active:hover:not(:disabled) { color: var(--dpm-accent-text); border-color: var(--dpm-accent-text); background: var(--dpm-accent-weak); }
.dpm-btn:disabled, .dpm-seg__btn:disabled, .dpm-switcher__chip:disabled, .dpm-settings-toggle:disabled, .ecp-center__btn:disabled { opacity: 1; color: var(--dpm-text-disabled); background: var(--dpm-disabled-bg); border-color: var(--dpm-disabled-border); box-shadow: none; cursor: not-allowed; }
.dpm-seg { background: var(--dpm-surface-2); border: 1px solid var(--dpm-border); }
.dpm-seg__btn { color: var(--dpm-text-2); opacity: 1; }
.dpm-seg__btn:hover:not(:disabled) { color: var(--dpm-text); background: var(--dpm-hover); }
.dpm-seg__btn--active, .dpm-seg__btn--active:hover:not(:disabled) { color: var(--dpm-accent-text); background: var(--dpm-accent-weak); opacity: 1; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dpm-accent-text) 38%, transparent); }
.dpm-btn:focus-visible, .dpm-seg__btn:focus-visible, .dpm-switcher__chip:focus-visible, .dpm-history__grip:focus-visible, .dpm-resize-grip:focus-visible, .ecp-center__btn:focus-visible, .ecp-center__link-btn:focus-visible, .dpm-settings-toggle:focus-visible { outline: 2px solid var(--dpm-focus); outline-offset: 2px; }
.dpm-resize-grip:focus-visible, .dpm-history__grip:focus-visible { outline-offset: -2px; }
.dpm-field { color: var(--dpm-text); background: var(--dpm-field-bg); border-color: var(--dpm-border-strong); opacity: 1; }
.dpm-field:hover:not(:disabled) { border-color: var(--dpm-accent-text); background: var(--dpm-field-bg); }
.dpm-field:focus-visible { color: var(--dpm-text); background: var(--dpm-field-bg); border-color: var(--dpm-accent-text); outline: 2px solid var(--dpm-focus); outline-offset: 1px; }
.dpm-field::placeholder, .dpm-panel input::placeholder, .ecp-center input::placeholder { color: var(--dpm-text-2); opacity: 1; }
.dpm-field:disabled { color: var(--dpm-text-disabled); background: var(--dpm-disabled-bg); border-color: var(--dpm-disabled-border); opacity: 1; -webkit-text-fill-color: var(--dpm-text-disabled); }
.dpm-field:disabled::placeholder { color: var(--dpm-text-disabled); opacity: 1; }
.dpm-panel option, .ecp-center option { color: var(--dpm-text); background: var(--dpm-surface); }
.dpm-settings-row { color: var(--dpm-text); background: var(--dpm-surface); border-color: var(--dpm-border); }
.dpm-settings-toggle { accent-color: var(--dpm-primary-bg); opacity: 1; }
.dpm-hint, .dpm-stage { color: var(--dpm-text); }
/* 历史区域：两侧共用响应式网格、可换行行内容与清晰状态。 */
.dpm-history { container-type: inline-size; container-name: dpm-history; color: var(--dpm-text); border-top-color: var(--dpm-border); gap: 7px; }
.dpm-history__grip::before { background: var(--dpm-border-strong); }
.dpm-history__grip:hover::before, .dpm-history__grip:focus-visible::before, .dpm-history--dragging .dpm-history__grip::before { background: var(--dpm-accent-text); }
.dpm-history__grip:focus-visible { background: var(--dpm-accent-weak); outline-color: var(--dpm-focus); }
.dpm-history__title { color: var(--dpm-text); white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; line-height: 1.4; }
.dpm-history__confirm { color: var(--dpm-text); border-color: color-mix(in srgb, var(--dpm-danger-text) 50%, transparent); background: color-mix(in srgb, var(--dpm-danger-text) 9%, transparent); }
.dpm-history__confirm-text { color: var(--dpm-text); }
.dpm-history__clear:not(:disabled):hover { color: var(--dpm-danger-text); border-color: var(--dpm-danger-text); }
.dpm-history__clear--active, .dpm-history__clear--active:hover:not(:disabled) { color: var(--dpm-danger-text); border-color: var(--dpm-danger-text); background: color-mix(in srgb, var(--dpm-danger-text) 12%, transparent); }
.dpm-history__filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 116px), 1fr)); gap: 6px; align-items: center; }
.dpm-history__filters .dpm-field { width: 100%; min-width: 0; max-width: 100%; height: 28px; font-size: 11.5px; color: var(--dpm-text); }
.dpm-history__filters .dpm-history__search { grid-column: 1 / -1; }
.dpm-history__filters .dpm-history__search::placeholder { color: var(--dpm-text-2); }
.dpm-history__status, .dpm-history__empty { color: var(--dpm-text-2); opacity: 1; }
.dpm-history__row { grid-template-columns: auto minmax(0, 1fr) auto; gap: 4px 8px; align-items: start; padding: 7px 8px; color: var(--dpm-text); background: var(--dpm-surface-2); border: 1px solid color-mix(in srgb, var(--dpm-border) 55%, transparent); }
.dpm-history__time { color: var(--dpm-text-2); opacity: 1; line-height: 19px; font-size: 11px; }
.dpm-history__action { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 5px; min-width: 0; overflow: visible; text-overflow: clip; white-space: normal; overflow-wrap: anywhere; line-height: 19px; }
.dpm-history__label { color: var(--dpm-text); font-weight: 560; }
.dpm-history__badge { color: var(--dpm-text-2); background: var(--dpm-surface); border: 1px solid var(--dpm-border); opacity: 1; line-height: 17px; padding: 0 5px; }
.dpm-history__badge--adb { color: var(--dpm-accent-text); background: var(--dpm-accent-weak); border-color: color-mix(in srgb, var(--dpm-accent-text) 38%, transparent); }
.dpm-history__badge--manual { color: var(--dpm-violet-text); background: color-mix(in srgb, var(--dpm-violet-text) 12%, transparent); border-color: color-mix(in srgb, var(--dpm-violet-text) 38%, transparent); }
.dpm-history__badge--readonly { color: var(--dpm-teal-text); background: color-mix(in srgb, var(--dpm-teal-text) 12%, transparent); border-color: color-mix(in srgb, var(--dpm-teal-text) 38%, transparent); }
.dpm-history__badge--connection { color: var(--dpm-warn-text); background: color-mix(in srgb, var(--dpm-warn-text) 12%, transparent); border-color: color-mix(in srgb, var(--dpm-warn-text) 38%, transparent); }
.dpm-history__summary { flex: 1 1 100%; color: var(--dpm-text-2); opacity: 1; font-size: 11.5px; line-height: 1.55; white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.dpm-history__device { color: var(--dpm-text-2); opacity: 1; font-size: 11px; line-height: 19px; }
.dpm-history__foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; padding-top: 2px; color: var(--dpm-text-2); font-size: 11.5px; }
.dpm-history__count { color: var(--dpm-text-2); opacity: 1; font-variant-numeric: tabular-nums; }
.dpm-history__more { flex: none; min-height: 28px; }
@container dpm-history (min-width: 600px) {
  .dpm-history__filters { grid-template-columns: repeat(5, minmax(0, 1fr)) minmax(190px, 2fr); }
  .dpm-history__filters .dpm-history__search { grid-column: auto; }
}
@container dpm-history (max-width: 420px) {
  .dpm-history__row { grid-template-columns: auto minmax(0, 1fr); }
  .dpm-history__device { grid-column: 2; text-align: left; }
  .dpm-history__title { font-size: 12px; }
}
/* 中心历史卡与中心专属可读性覆盖。 */
.ecp-center__history-scope { gap: 10px; }
.ecp-center__history-shell { min-width: 0; padding: 10px 12px; border: 1px solid var(--dpm-border); border-radius: var(--ecp-radius); background: var(--dpm-surface); }
.ecp-center__history-shell .dpm-history { margin-top: 0; padding-top: 0; border-top: 0; }
.ecp-center__logo, .ecp-center__btn--primary { color: var(--dpm-on-primary); background: var(--dpm-primary-bg); }
.ecp-center__btn--primary:hover:not(:disabled) { color: var(--dpm-on-primary); background: var(--dpm-primary-hover); }
.ecp-center__btn--ghost, .ecp-center__btn--quiet { color: var(--dpm-text); background: var(--dpm-surface); border-color: var(--dpm-border-strong); }
.ecp-center__btn--ghost:hover:not(:disabled), .ecp-center__btn--quiet:hover:not(:disabled) { color: var(--dpm-text); background: var(--dpm-hover); border-color: var(--dpm-accent-text); }
.ecp-center__btn { opacity: 1; }
.ecp-center__link-btn, .ecp-center__section-action:hover, .ecp-center__status[data-tone="brand"] { color: var(--dpm-accent-text); }
.ecp-center__link-btn:hover { color: var(--dpm-text); }
.ecp-center__updated, .ecp-center__workspace-hint, .ecp-center__history-hint, .ecp-center__device-meta, .ecp-center__state-desc { color: var(--dpm-text-2); }
.ecp-center__subtitle { color: var(--dpm-text-2); }
.ecp-center__section-count, .ecp-center__metric { color: var(--dpm-text-2); background: var(--dpm-surface-2); border: 1px solid var(--dpm-border); }
.ecp-center__metrics-divider { background: var(--dpm-border-strong); }
.ecp-center__summary, .ecp-center__device { border-color: var(--dpm-border); }
.ecp-center__alert { color: var(--dpm-text); border-color: color-mix(in srgb, var(--dpm-danger-text) 45%, transparent); background: color-mix(in srgb, var(--dpm-danger-text) 9%, transparent); }
.ecp-center__alert[data-tone="warn"] { border-color: color-mix(in srgb, var(--dpm-warn-text) 45%, transparent); background: color-mix(in srgb, var(--dpm-warn-text) 10%, transparent); }
.ecp-center__alert-icon { color: var(--dpm-danger-text); }
.ecp-center__alert[data-tone="warn"] .ecp-center__alert-icon { color: var(--dpm-warn-text); }
.ecp-center__filter { color: var(--dpm-text-2); }
.ecp-center__filter[aria-pressed="true"] { color: var(--dpm-text); background: var(--dpm-surface); }
.ecp-center__btn:focus-visible, .ecp-center__link-btn:focus-visible, .ecp-center__section-action:focus-visible, .ecp-center__filter:focus-visible { outline: 2px solid var(--dpm-focus); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .dpm-btn, .dpm-switcher__chip, .dpm-device-card { transition: none; } }

/* === 高分辨率显示：按逻辑容器增宽而非按 DPR 盲目放大；旧断点规则不改写 === */
.dpm-panel, .ecp-center { --dpm-hairline: 1px; }
.dpm-panel, .dpm-header, .dpm-banner, .dpm-device-card, .dpm-pair, .dpm-settings-row, .dpm-btn, .dpm-field, .dpm-seg, .dpm-history__confirm { border-width: var(--dpm-hairline); }
.dpm-device-card__head, .dpm-device-card__notice { border-bottom-width: var(--dpm-hairline); }
.dpm-history, .dpm-resize-bar { border-top-width: var(--dpm-hairline); }
.ecp-center { --ecp-radius: 16px; }
@container ecp-center (min-width: 1680px) {
  .ecp-center__inner {
    --hr-body: 14px; --hr-small: 13px; --hr-xs: 12px;
    --hr-title: 25px; --hr-logo: 44px; --hr-logo-icon: 27px;
    --hr-section: 16px; --hr-count: 13px;
    --hr-panel-font: 14px; --hr-panel-pad: 16px; --hr-panel-gap: 12px;
    --hr-radius: 18px; --hr-card-radius: 14px; --hr-control: 34px;
    --hr-field-font: 13.5px; --hr-tool-height: 38px; --hr-tool-font: 13.5px;
    --hr-icon: 15px; --hr-tool-radius: 10px; --hr-tool-track: 132px;
    --hr-gap: 14px; --hr-col-gap: 20px;
    width: 94cqw; max-width: 3040px;
    grid-template-columns: clamp(300px, 18cqw, 380px) minmax(0, 1fr);
    padding: 18px clamp(24px, 1.7cqw, 48px) 26px; gap: var(--hr-gap);
  }
  .ecp-center__header { gap: calc(var(--hr-gap) - 4px) calc(var(--hr-gap) + 2px); }
  .ecp-center__identity { gap: calc(var(--hr-gap) + 2px); }
  .ecp-center__logo { width: var(--hr-logo); height: var(--hr-logo); border-radius: calc(var(--hr-logo) * .28); }
  .ecp-center__logo > svg { width: var(--hr-logo-icon); height: var(--hr-logo-icon); }
  .ecp-center__title { font-size: var(--hr-title); }
  .ecp-center__subtitle { margin-top: 3px; font-size: var(--hr-small); line-height: 1.5; }
  .ecp-center__header-side { gap: calc(var(--hr-gap) - 2px); }
  .ecp-center__updated { font-size: var(--hr-xs); }
  .ecp-center__btn { min-height: var(--hr-control); padding: 0 calc(var(--hr-gap) - 2px); gap: 7px; border-radius: calc(var(--hr-tool-radius) + 2px); font-size: var(--hr-body); }
  .ecp-center__btn > svg { width: var(--hr-icon); height: var(--hr-icon); }
  .ecp-center__summary { padding: calc(var(--hr-gap) - 2px) calc(var(--hr-gap) + 4px); gap: var(--hr-gap); border-radius: var(--hr-radius); }
  .ecp-center__summary-main { gap: var(--hr-gap); }
  .ecp-center__summary-dot { width: calc(var(--hr-small) * .77); height: calc(var(--hr-small) * .77); box-shadow: 0 0 0 calc(var(--hr-small) * .31) color-mix(in srgb, var(--ecp-ok) 14%, transparent); }
  .ecp-center__summary-text { font-size: calc(var(--hr-body) + .5px); }
  .ecp-center__metrics { gap: calc(var(--hr-gap) - 4px); }
  .ecp-center__metric { padding: calc(var(--hr-gap) / 2 - 1px) calc(var(--hr-gap) / 2 + 4px); gap: 6px; font-size: var(--hr-small); }
  .ecp-center__metric strong { font-size: var(--hr-body); }
  .ecp-center__metrics-divider { height: calc(var(--hr-small) + 5px); }
  .ecp-center__alert { padding: var(--hr-panel-gap); gap: 10px; border-radius: var(--hr-card-radius); font-size: var(--hr-small); line-height: 1.6; }
  .ecp-center__alert-icon { width: calc(var(--hr-icon) + 3px); height: calc(var(--hr-icon) + 3px); }
  .ecp-center__section-head { gap: var(--hr-gap); min-height: calc(var(--hr-gap) * 2 + 2px); }
  .ecp-center__section-title { font-size: var(--hr-section); gap: 9px; }
  .ecp-center__section-count { min-width: calc(var(--hr-count) + 11px); height: calc(var(--hr-count) + 11px); padding: 0 8px; font-size: var(--hr-count); }
  .ecp-center__section-action { gap: 6px; padding: 6px 10px; font-size: var(--hr-small); border-radius: calc(var(--hr-tool-radius) + 1px); }
  .ecp-center__devices { gap: calc(var(--hr-panel-gap) - 2px); }
  .ecp-center__device { gap: calc(var(--hr-panel-gap) * .75); padding: var(--hr-panel-gap) calc(var(--hr-panel-gap) + 2px); border-radius: var(--hr-radius); }
  .ecp-center__device-top { gap: var(--hr-panel-gap); }
  .ecp-center__device-id { gap: var(--hr-panel-gap); }
  .ecp-center__platform { width: calc(var(--hr-icon) * 2.8); height: calc(var(--hr-icon) * 2.8); border-radius: calc(var(--hr-icon) * .9); }
  .ecp-center__platform > svg { width: calc(var(--hr-icon) + 5px); height: calc(var(--hr-icon) + 5px); }
  .ecp-center__device-copy { gap: 3px; }
  .ecp-center__device-name { font-size: calc(var(--hr-body) + 2px); }
  .ecp-center__device-meta { font-size: var(--hr-xs); }
  .ecp-center__status { gap: 6px; padding: 4px 10px; font-size: calc(var(--hr-xs) + .5px); }
  .ecp-center__device-actions { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center__workspace { gap: calc(var(--hr-gap) - 4px); }
  .ecp-center__workspace-head { gap: 8px var(--hr-gap); min-height: calc(var(--hr-gap) * 2 + 2px); }
  .ecp-center__workspace-titles { gap: 6px var(--hr-gap); }
  .ecp-center__workspace-hint { font-size: var(--hr-small); line-height: 1.55; }
  .ecp-center__history-scope { gap: calc(var(--hr-panel-gap) * .8); }
  .ecp-center__workspace-head .ecp-center__section-action { margin-right: 0; }
  .ecp-center__history-shell { padding: calc(var(--hr-panel-gap) - 2px) var(--hr-panel-gap); border-radius: var(--hr-radius); }

  .ecp-center .dpm-panel { font-size: var(--hr-panel-font); line-height: 1.5; gap: var(--hr-panel-gap); border-radius: var(--hr-radius); }
  .ecp-center .dpm-panel--embedded { padding: var(--hr-panel-pad); }
  .ecp-center .dpm-header { gap: calc(var(--hr-panel-gap) / 2); padding: var(--hr-panel-gap); border-radius: var(--hr-card-radius); }
  .ecp-center .dpm-row { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-subbar { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-caption { font-size: var(--hr-body); line-height: 1.5; }
  .ecp-center .dpm-stream-ctrls { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-workbench, .ecp-center .dpm-stage-area { gap: calc(var(--hr-gap) - 4px); }
  .ecp-center .dpm-field { height: var(--hr-control); padding: 0 12px; font-size: var(--hr-field-font); border-radius: calc(var(--hr-tool-radius) - 1px); }
  .ecp-center .dpm-field.dpm-field--compact { height: calc(var(--hr-control) - 2px); padding: 0 10px; font-size: var(--hr-tool-font); }
  .ecp-center .dpm-btn { height: auto; min-height: var(--hr-control); padding: 5px calc(var(--hr-gap) - 2px); gap: 6px; font-size: var(--hr-body); border-radius: var(--hr-tool-radius); }
  .ecp-center .dpm-btn svg { width: var(--hr-icon); height: var(--hr-icon); }
  .ecp-center .dpm-quickbar { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-quickbar > .dpm-toolbar { grid-template-columns: repeat(12, minmax(0, var(--hr-tool-track))); justify-content: space-between; gap: calc(var(--hr-gap) - 6px) calc(var(--hr-gap) - 4px); }
  .ecp-center .dpm-toolbar .dpm-btn { width: 100%; min-height: var(--hr-tool-height); padding: 6px 8px; gap: 6px; font-size: var(--hr-tool-font); line-height: 1.3; border-radius: var(--hr-tool-radius); }
  .ecp-center .dpm-switcher { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-switcher__label { font-size: var(--hr-small); }
  .ecp-center .dpm-switcher__chip { min-height: var(--hr-control); padding: calc(var(--hr-gap) / 3) calc(var(--hr-gap) - 2px); gap: calc(var(--hr-gap) / 2); font-size: var(--hr-field-font); line-height: 1.4; }
  .ecp-center .dpm-switcher__dot { width: calc(var(--hr-small) * .46); height: calc(var(--hr-small) * .46); }
  .ecp-center .dpm-pair { padding: calc(var(--hr-panel-gap) - 2px); border-radius: calc(var(--hr-tool-radius) + 2px); }
  .ecp-center .dpm-pair .dpm-field { flex-basis: 160px; }
  .ecp-center .dpm-device-card { border-radius: var(--hr-card-radius); }
  .ecp-center .dpm-device-card__head { min-height: calc(var(--hr-control) + 4px); padding: 5px 8px 5px 12px; gap: 8px; }
  .ecp-center .dpm-device-card__title { gap: 8px; }
  .ecp-center .dpm-device-card__name { font-size: calc(var(--hr-body) + 1px); }
  .ecp-center .dpm-device-card__meta { font-size: var(--hr-xs); }
  .ecp-center .dpm-device-card__badge { padding: 0 7px; font-size: calc(var(--hr-xs) - .5px); line-height: 1.6; }
  .ecp-center .dpm-device-card__actions { gap: calc(var(--hr-gap) / 2 - 1px); }
  .ecp-center .dpm-device-card__notice { padding: 6px 12px; font-size: var(--hr-xs); }
  .ecp-center .dpm-resize-bar { min-height: calc(var(--hr-control) - 8px); padding: 0 4px 0 11px; gap: 8px; font-size: var(--hr-xs); line-height: 1.5; }
  .ecp-center .dpm-resize-grip { width: 34px; height: calc(var(--hr-control) - 8px); }
  .ecp-center .dpm-resize-grip::after { width: 14px; height: 14px; }
  .ecp-center .dpm-empty-device { max-width: 36ch; gap: 11px; line-height: 1.6; }
  .ecp-center .dpm-empty-device__badge { padding: 10px; border-radius: 13px; }
  .ecp-center .dpm-empty-device__badge svg { width: calc(var(--hr-icon) + 4px); height: calc(var(--hr-icon) + 4px); }
  .ecp-center .dpm-history { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-history__grip { height: 22px; }
  .ecp-center .dpm-history__title { font-size: var(--hr-body); }
  .ecp-center .dpm-history__actions { gap: calc(var(--hr-gap) / 2 - 1px); }
  .ecp-center .dpm-history__actions .dpm-btn { min-height: calc(var(--hr-control) - 2px); padding: 0 calc(var(--hr-gap) - 4px); font-size: var(--hr-small); border-radius: calc(var(--hr-tool-radius) - 2px); }
  .ecp-center .dpm-history__confirm { padding: 7px 9px; gap: 6px 8px; border-radius: calc(var(--hr-tool-radius) - 1px); font-size: var(--hr-small); line-height: 1.5; }
  .ecp-center .dpm-history__filters { gap: calc(var(--hr-gap) - 6px); }
  .ecp-center .dpm-history__filters .dpm-field { height: calc(var(--hr-control) - 2px); padding: 0 10px; font-size: var(--hr-small); border-radius: calc(var(--hr-tool-radius) - 2px); }
  .ecp-center .dpm-history__list { gap: 6px; }
  .ecp-center .dpm-history__row { gap: 6px 10px; padding: calc(var(--hr-panel-gap) - 3px) calc(var(--hr-panel-gap) - 1px); border-radius: calc(var(--hr-tool-radius) - 3px); }
  .ecp-center .dpm-history__time { font-size: var(--hr-xs); line-height: 1.65; }
  .ecp-center .dpm-history__action { gap: 5px 6px; line-height: 1.65; }
  .ecp-center .dpm-history__label { font-size: var(--hr-body); }
  .ecp-center .dpm-history__badge { padding: 1px 6px; border-radius: 6px; font-size: var(--hr-xs); line-height: 1.5; }
  .ecp-center .dpm-history__summary { font-size: var(--hr-small); line-height: 1.55; }
  .ecp-center .dpm-history__device { font-size: var(--hr-xs); line-height: 1.65; }
  .ecp-center .dpm-history__foot { gap: 8px 12px; font-size: var(--hr-small); }
  .ecp-center .dpm-history__more { min-height: calc(var(--hr-control) - 2px); padding: 0 12px; font-size: var(--hr-small); }
}
@container ecp-center (min-width: 2400px) {
  .ecp-center__inner {
    --hr-body: 15px; --hr-small: 14px; --hr-xs: 13px;
    --hr-title: 28px; --hr-logo: 48px; --hr-logo-icon: 30px;
    --hr-section: 18px; --hr-count: 14px;
    --hr-panel-font: 15px; --hr-panel-pad: 18px; --hr-panel-gap: 14px;
    --hr-radius: 20px; --hr-card-radius: 16px; --hr-control: 36px;
    --hr-field-font: 14.5px; --hr-tool-height: 40px; --hr-tool-font: 14.5px;
    --hr-icon: 17px; --hr-tool-radius: 11px; --hr-tool-track: 134px;
    --hr-gap: 16px; --hr-col-gap: 20px;
    --hr-devices: clamp(300px, 12cqw, 400px); --hr-history: clamp(460px, 17cqw, 540px);
    grid-template-columns: var(--hr-devices) minmax(0, 1fr) var(--hr-history);
    column-gap: var(--hr-col-gap);
  }
  .ecp-center__grid { display: contents; }
  .ecp-center__grid > .ecp-center__column:not(.ecp-center__history-scope) { grid-column: 1; grid-row: 3; display: flex; flex-direction: column; gap: var(--hr-panel-gap); min-width: 0; min-height: 0; align-self: stretch; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding-right: 4px; }
  .ecp-center__history-scope { grid-column: 3; grid-row: 3; min-width: 0; min-height: 0; align-self: stretch; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding-right: 3px; }
}
@container ecp-center (min-width: 3200px) {
  .ecp-center__inner {
    --hr-body: 16px; --hr-small: 15px; --hr-xs: 14px;
    --hr-title: 30px; --hr-logo: 50px; --hr-logo-icon: 32px;
    --hr-section: 20px; --hr-count: 15px;
    --hr-panel-font: 16px; --hr-panel-pad: 20px; --hr-panel-gap: 16px;
    --hr-radius: 22px; --hr-card-radius: 18px; --hr-control: 40px;
    --hr-field-font: 15.5px; --hr-tool-height: 42px; --hr-tool-font: 15px;
    --hr-icon: 18px; --hr-tool-radius: 12px; --hr-tool-track: 140px;
    --hr-gap: 18px; --hr-col-gap: 24px;
  }
}
/* 独立右侧栏不参与中心三列，仅随高分辨率视口适度提高共享控件密度。 */
@media (min-width: 2200px) {
  .dpm-panel:not(.dpm-panel--embedded) { --side-body: 13px; --side-small: 12.5px; --side-icon: 14px; --side-control: 34px; --side-tool: 34px; font-size: var(--side-body); line-height: 1.55; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-header { gap: 8px; padding: 10px; border-radius: 13px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-btn { height: auto; min-height: var(--side-control); padding: 5px 10px; gap: 5px; font-size: var(--side-body); border-radius: 9px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-btn svg { width: var(--side-icon); height: var(--side-icon); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-field { height: var(--side-control); padding: 0 10px; font-size: var(--side-body); border-radius: 9px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-field.dpm-field--compact { height: calc(var(--side-control) - 2px); padding: 0 8px; font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-toolbar .dpm-btn { min-height: var(--side-tool); padding: 4px 6px; gap: 4px; font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-switcher__label { font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-switcher__chip { min-height: 30px; padding: 4px 10px; gap: 6px; font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-caption { font-size: var(--side-body); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-device-card__head { min-height: calc(var(--side-control) + 6px); padding: 5px 8px 5px 10px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-device-card__name { font-size: calc(var(--side-body) + 1px); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-device-card__meta { font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-device-card__badge { padding: 1px 6px; font-size: 11.5px; line-height: 1.6; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-resize-bar { min-height: 26px; font-size: 12px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history { gap: 8px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__title { font-size: var(--side-body); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__filters { gap: 7px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__filters .dpm-field { height: calc(var(--side-control) - 3px); padding: 0 9px; font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__time, .dpm-panel:not(.dpm-panel--embedded) .dpm-history__device { font-size: calc(var(--side-small) - 1px); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__summary { font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__foot { font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__actions { gap: 6px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__actions .dpm-btn { min-height: 30px; padding: 0 9px; font-size: var(--side-small); }
}
@media (min-width: 3000px) {
  .dpm-panel:not(.dpm-panel--embedded) { --side-body: 14px; --side-small: 13px; --side-icon: 15px; --side-control: 36px; --side-tool: 36px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-switcher__chip { min-height: 32px; padding: 5px 11px; font-size: var(--side-small); }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-device-card__badge { font-size: 12px; }
  .dpm-panel:not(.dpm-panel--embedded) .dpm-history__actions .dpm-btn { min-height: 32px; padding: 0 10px; }
}
/* === 操作历史 v2：记录层级、自然日脉络、稳定滚动与完整状态 === */
.dpm-history { min-width: 0; gap: 8px; border-top: 0; }
.dpm-history__grip { height: 20px; }
.dpm-history__head { min-height: 32px; gap: 7px; align-items: center; }
.dpm-history__toggle { flex: none; }
.dpm-history__title { flex: 1 1 auto; min-width: 0; font-size: 13px; font-weight: 630; letter-spacing: .01em; line-height: 1.5; }
.dpm-history__actions { margin-left: auto; flex: 0 1 auto; flex-wrap: wrap; justify-content: flex-end; }
.dpm-history__list { flex: 0 0 auto; display: flex; flex-direction: column; gap: 6px; min-height: 0; margin: 0; padding: 0 5px 2px 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--dpm-border-strong) transparent; scrollbar-gutter: stable; border-radius: 8px; }
.dpm-history__list::-webkit-scrollbar { width: 8px; height: 8px; }
.dpm-history__list::-webkit-scrollbar-track { background: transparent; }
.dpm-history__list::-webkit-scrollbar-thumb { background: var(--dpm-border-strong); border: 2px solid transparent; border-radius: 999px; background-clip: padding-box; }
.dpm-history__list:hover::-webkit-scrollbar-thumb { background: var(--dpm-accent-text); background-clip: padding-box; }
.dpm-history__row { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 3px 8px; padding: 9px 10px; color: var(--dpm-text); background: var(--dpm-surface-2); border: var(--dpm-hairline, 1px) solid color-mix(in srgb, var(--dpm-border) 62%, transparent); border-radius: 10px; transition: background-color .14s ease, border-color .14s ease; }
.dpm-history__row:hover { background: color-mix(in srgb, var(--dpm-accent-text) 6%, var(--dpm-surface-2)); border-color: color-mix(in srgb, var(--dpm-accent-text) 34%, var(--dpm-border)); }
.dpm-history__day { grid-column: 1 / -1; position: sticky; top: 0; z-index: 1; margin: 0 -2px -1px; padding: 6px 6px 5px; color: var(--dpm-text-2); background: color-mix(in srgb, var(--dpm-surface) 94%, transparent); border-bottom: var(--dpm-hairline, 1px) solid var(--dpm-border); font-size: 11px; font-weight: 650; line-height: 1.4; letter-spacing: .03em; }
.dpm-history__time { grid-column: 1; grid-row: 2; align-self: start; padding-top: 1px; color: var(--dpm-text-2); font-size: 11px; font-variant-numeric: tabular-nums; line-height: 19px; white-space: nowrap; }
.dpm-history__action { grid-column: 2; grid-row: 2; display: flex; align-items: center; flex-wrap: wrap; gap: 3px 5px; min-width: 0; line-height: 19px; }
.dpm-history__label { color: var(--dpm-text); font-size: 12.5px; font-weight: 600; overflow-wrap: anywhere; }
.dpm-history__badge { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 5px; font-size: 11px; font-weight: 560; line-height: 17px; white-space: nowrap; }
.dpm-history__result { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; padding: 0 5px; border-radius: 999px; font-size: 11px; font-weight: 650; line-height: 18px; white-space: nowrap; color: var(--dpm-text-2); background: var(--dpm-surface); border: 1px solid var(--dpm-border); }
.dpm-history__result::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.dpm-history__result[data-result="ok"] { color: var(--dpm-ok-text); background: color-mix(in srgb, var(--dpm-ok-text) 10%, transparent); border-color: color-mix(in srgb, var(--dpm-ok-text) 32%, transparent); }
.dpm-history__result[data-result="failed"] { color: var(--dpm-danger-text); background: color-mix(in srgb, var(--dpm-danger-text) 10%, transparent); border-color: color-mix(in srgb, var(--dpm-danger-text) 36%, transparent); }
.dpm-history__result[data-result="pending"] { color: var(--dpm-warn-text); background: color-mix(in srgb, var(--dpm-warn-text) 10%, transparent); border-color: color-mix(in srgb, var(--dpm-warn-text) 32%, transparent); }
.dpm-history__summary { grid-column: 2 / -1; grid-row: 3; color: var(--dpm-text-2); font-size: 12px; line-height: 1.6; white-space: normal; overflow-wrap: anywhere; }
.dpm-history__device { grid-column: 3; grid-row: 2; align-self: start; max-width: 11em; color: var(--dpm-text-2); font-size: 11px; line-height: 19px; text-align: right; white-space: normal; overflow-wrap: anywhere; }
.dpm-history__foot { padding-top: 3px; color: var(--dpm-text-2); line-height: 1.5; }
.dpm-history__reset { color: var(--dpm-accent-text) !important; border-color: color-mix(in srgb, var(--dpm-accent-text) 45%, transparent) !important; background: var(--dpm-accent-weak) !important; }
.dpm-history__empty { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 2px 10px; padding: 16px 12px; color: var(--dpm-text-2); background: color-mix(in srgb, var(--dpm-surface-2) 72%, transparent); border: var(--dpm-hairline, 1px) dashed var(--dpm-border); border-radius: 11px; opacity: 1; }
.dpm-history__empty-icon { grid-row: 1 / 3; display: grid; place-items: center; width: 34px; height: 34px; color: var(--dpm-text-2); background: var(--dpm-surface); border-radius: 10px; }
.dpm-history__empty-text { color: var(--dpm-text); font-size: 12.5px; font-weight: 600; line-height: 1.5; }
.dpm-history__empty-hint { color: var(--dpm-text-2); font-size: 11.5px; line-height: 1.55; }
.dpm-history__empty--loading { border-style: solid; }
@media (min-width: 0px) {
  .ecp-center .dpm-history__title { font-size: var(--hr-body, 13px); }
  .ecp-center .dpm-history__time, .ecp-center .dpm-history__device { font-size: var(--hr-xs, 11px); }
  .ecp-center .dpm-history__label { font-size: calc(var(--hr-body, 13px) - .5px); }
  .ecp-center .dpm-history__summary { font-size: var(--hr-small, 12px); }
  .ecp-center .dpm-history__row { gap: 4px 10px; padding: 10px 12px; border-radius: calc(var(--hr-tool-radius, 9px)); }
  .ecp-center .dpm-history__result { font-size: var(--hr-xs, 11px); line-height: calc(var(--hr-xs, 11px) + 8px); padding: 0 7px; }
  .ecp-center .dpm-history__day { font-size: var(--hr-xs, 11px); }
  .ecp-center .dpm-history__empty { padding: calc(var(--hr-panel-gap, 12px)); }
  .ecp-center .dpm-history__empty-text { font-size: var(--hr-body, 13px); }
  .ecp-center .dpm-history__empty-hint { font-size: var(--hr-small, 12px); }
}
@container dpm-history (max-width: 420px) {
  .dpm-history__row { grid-template-columns: auto minmax(0, 1fr); }
  .dpm-history__action { grid-column: 2; }
  .dpm-history__summary { grid-column: 1 / -1; grid-row: 3; }
  .dpm-history__device { grid-column: 1 / -1; grid-row: 4; max-width: none; text-align: left; }
  .dpm-history__row .dpm-history__day { grid-column: 1 / -1; grid-row: 1; }
}
/* 舞台始终是深色画布：空态使用独立于页面主题的高对比前景，浅色主题下也不让深字落黑底。 */
.dpm-stage .dpm-empty-device, .dpm-runtime-layer .dpm-empty-device { color: #d7e1ef; }
.dpm-stage .dpm-empty-device__badge, .dpm-runtime-layer .dpm-empty-device__badge { color: #d7e1ef; background: rgba(215,225,239,.10); }
.dpm-stage .dpm-empty-device__badge--ready, .dpm-runtime-layer .dpm-empty-device__badge--ready { color: #6ee7b7; background: rgba(52,211,153,.13); }
.dpm-stage .dpm-empty-device__badge--warn, .dpm-runtime-layer .dpm-empty-device__badge--warn { color: #fcd34d; background: rgba(251,191,36,.13); }
/* === 可调工作区：流式内容区、真实分隔条与无固定上限的窗格 === */
.dpm-device-card[data-window-size] { max-width: 100%; max-height: 100%; }
.ecp-center__inner { width: 100%; max-width: none; position: relative; }
.ecp-center__divider { display: none; position: relative; width: 10px; min-width: 10px; height: 100%; cursor: col-resize; touch-action: none; user-select: none; -webkit-user-select: none; z-index: 3; outline: none; }
.ecp-center__divider::before { content: ''; position: absolute; top: 16px; bottom: 16px; left: 4px; width: 2px; border-radius: 999px; background: color-mix(in srgb, var(--dpm-border-strong) 68%, transparent); transition: background-color .14s ease, width .14s ease, left .14s ease; }
.ecp-center__divider:hover::before, .ecp-center__divider:focus-visible::before, .ecp-center__inner[data-layout-dragging="rail"] .ecp-center__divider--rail::before, .ecp-center__inner[data-layout-dragging="history"] .ecp-center__divider--history::before { left: 3px; width: 4px; background: var(--dpm-accent-text); }
.ecp-center__divider:focus-visible { border-radius: 8px; outline: 2px solid var(--dpm-focus); outline-offset: -1px; background: var(--dpm-accent-weak); }
.ecp-center__inner[data-layout-dragging] { user-select: none; -webkit-user-select: none; cursor: col-resize; }
.ecp-center__inner[data-layout-dragging] * { cursor: col-resize !important; }
@container ecp-center (min-width: 1680px) { .ecp-center__inner { width: 100%; max-width: none; } }
@container ecp-center (min-width: 1120px) {
  .ecp-center__inner { grid-template-columns: minmax(0, var(--center-rail, 23%)) 10px minmax(0, 1fr); column-gap: 0; }
  .ecp-center__inner > .ecp-center__workspace { grid-column: 3; }
  .ecp-center__inner > .ecp-center__divider--rail { display: block; grid-column: 2; grid-row: 3; }
  .ecp-center__inner > .ecp-center__grid { grid-column: 1; grid-row: 3; overflow: hidden; padding-right: 0; }
  .ecp-center__inner > .ecp-center__grid > .ecp-center__column:first-child { flex: 1 1 0; min-height: 0; padding-right: 4px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--dpm-border-strong) transparent; }
  .ecp-center__inner > .ecp-center__grid > .ecp-center__history-scope { flex: 0 1 auto; min-height: 0; overflow: hidden; }
  .ecp-center__history-scope .dpm-history__list { scrollbar-gutter: stable; }
}
@container ecp-center (min-width: 2400px) {
  .ecp-center__inner { grid-template-columns: minmax(0, var(--center-studio-rail, 16%)) 10px minmax(0, 1fr) 10px minmax(0, var(--center-history, 25%)); column-gap: 0; }
  .ecp-center__inner > .ecp-center__grid { display: contents; }
  .ecp-center__inner > .ecp-center__grid > .ecp-center__column:first-child { grid-column: 1; grid-row: 3; display: flex; flex-direction: column; gap: var(--hr-panel-gap, 12px); min-width: 0; min-height: 0; align-self: stretch; padding-right: 4px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--dpm-border-strong) transparent; }
  .ecp-center__inner > .ecp-center__workspace { grid-column: 3; }
  .ecp-center__inner > .ecp-center__divider--history { display: block; grid-column: 4; grid-row: 3; }
  .ecp-center__inner > .ecp-center__grid > .ecp-center__history-scope { grid-column: 5; grid-row: 3; display: flex; flex-direction: column; align-self: stretch; min-width: 0; min-height: 0; padding-right: 0; overflow: hidden; }
  .ecp-center__history-scope .ecp-center__history-shell { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; padding: 0; border: 0; background: transparent; overflow: hidden; }
  .ecp-center__history-scope .dpm-history { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; overflow: hidden; }
  .ecp-center__history-scope .dpm-history__list { flex: 1 1 auto; height: auto !important; min-height: 0; }
  .ecp-center__history-scope .dpm-history__grip { display: none; }
  .ecp-center__history-scope .dpm-history__filters { flex: none; }
}
@media (prefers-reduced-motion: reduce) { .dpm-history__row, .ecp-center__divider::before { transition: none; } }
/* === 历史折叠偏好：只留紧凑标题栏；超宽三列折叠时释放历史列宽度，展开恢复保存比例 === */
.dpm-panel .dpm-history--collapsed, .ecp-center .dpm-history--collapsed { gap: 0; padding-top: 0; }
.dpm-history--collapsed .dpm-history__head { min-height: 30px; gap: 6px; }
.dpm-history--collapsed .dpm-history__title { flex: 0 1 auto; overflow-wrap: anywhere; }
@container ecp-center (min-width: 2400px) {
  .ecp-center__inner[data-history-collapsed="true"] { grid-template-columns: minmax(0, var(--center-studio-rail, 16%)) 10px minmax(0, 1fr) clamp(14rem, 7vw, 18rem); }
  .ecp-center__inner[data-history-collapsed="true"] > .ecp-center__grid > .ecp-center__history-scope { grid-column: 4; grid-row: 3; align-self: start; width: auto; min-width: 0; overflow: visible; }
  .ecp-center__inner[data-history-collapsed="true"] .ecp-center__history-shell { display: flex; flex: none; width: auto; min-width: 0; align-items: center; padding: 6px 10px; border: 1px solid var(--dpm-border); border-radius: var(--ecp-radius); background: var(--dpm-surface); overflow: hidden; }
  .ecp-center__inner[data-history-collapsed="true"] .dpm-history { display: flex; flex: none; width: 100%; min-width: 0; overflow: visible; }
  .ecp-center__inner[data-history-collapsed="true"] .dpm-history__head { flex-wrap: nowrap; white-space: nowrap; min-width: max-content; }
  .ecp-center__inner[data-history-collapsed="true"] .dpm-history__title { flex: none; white-space: nowrap; overflow-wrap: normal; }
}

`

    function mountStyles() {
      try {
        if (typeof document === 'undefined') return () => {}
        document.getElementById(STYLE_ID)?.remove()
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        document.head?.appendChild(style)
        return () => { style.remove() }
      } catch {
        return () => {}
      }
    }

    function SpeakerIcon({ muted = false }) {
      const shape = (d, key) => h('path', {
        key, d, fill: 'none', stroke: 'currentColor', strokeWidth: 1.25,
        strokeLinecap: 'round', strokeLinejoin: 'round'
      })
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none' }
      }, [
        shape('M3 6.25h2.1L7.6 4.1v7.8L5.1 9.75H3z', 'body'),
        muted
          ? shape('M10.5 6.3l3.2 3.4M13.7 6.3l-3.2 3.4', 'mute')
          : shape('M9.6 5.9a3.1 3.1 0 0 1 0 4.2M11.3 4.2a5.6 5.6 0 0 1 0 7.6', 'wave')
      ])
    }

    const ICON_PATHS = {
      back: ['M10 3.5L5.5 8l4.5 4.5'],
      home: ['M3.5 7.2L8 3.5l4.5 3.7v4.6a.7.7 0 0 1-.7.7H4.2a.7.7 0 0 1-.7-.7z'],
      tasks: ['M3.5 5.2h6.8v6.8H3.5z', 'M6 3.5h6.5V10'],
      'vol-down': ['M4.5 8h7'],
      'vol-up': ['M4.5 8h7', 'M8 4.5v7'],
      power: ['M8 2.8v4.8', 'M5.2 4.5a4.5 4.5 0 1 0 5.6 0'],
      rotate: ['M12.5 5.5A4.8 4.8 0 0 0 4 4.8L3.2 5.6', 'M3.2 3.2v2.4h2.4', 'M3.5 10.5A4.8 4.8 0 0 0 12 11.2l.8-.8', 'M12.8 12.8v-2.4h-2.4'],
      notifications: ['M8 3.2a3.2 3.2 0 0 1 3.2 3.2v2.4l1.1 1.4H3.7l1.1-1.4V6.4A3.2 3.2 0 0 1 8 3.2z', 'M6.8 12.2a1.3 1.3 0 0 0 2.4 0'],
      control: ['M3.5 5.5h9', 'M3.5 10.5h9', 'M6.2 4v3', 'M9.8 9v3'],
      fullscreen: ['M3.2 6V3.2H6', 'M10 3.2h2.8V6', 'M12.8 10v2.8H10', 'M6 12.8H3.2V10'],
      'exit-fullscreen': ['M6 3.2V6H3.2', 'M10 3.2V6h2.8', 'M12.8 10H10v2.8', 'M3.2 10H6v2.8'],
      rebuild: ['M12.8 8a4.8 4.8 0 1 1-1.3-3.3L12.8 6', 'M12.8 3.4V6h-2.6'],
      wifi: ['M2.8 6.4a7.5 7.5 0 0 1 10.4 0', 'M4.8 8.7a4.6 4.6 0 0 1 6.4 0', 'M6.9 11a1.6 1.6 0 0 1 2.2 0'],
      pair: ['M6.5 9.5l3-3', 'M5.4 7.2L4.2 8.4a2.3 2.3 0 0 0 3.2 3.2l1.2-1.2', 'M10.6 8.8l1.2-1.2a2.3 2.3 0 0 0-3.2-3.2L7.4 5.6'],
      unlink: ['M3.2 3.2l9.6 9.6', 'M5.2 8.6a4.6 4.6 0 0 1 1.4-1', 'M9.8 6a7.5 7.5 0 0 1 3.4 1.6'],
      'chevron-up': ['M4 10l4-4 4 4'],
      'chevron-down': ['M4 6l4 4 4-4'],
      phone: ['M5.2 2.5h5.6a1.2 1.2 0 0 1 1.2 1.2v8.6a1.2 1.2 0 0 1-1.2 1.2H5.2A1.2 1.2 0 0 1 4 12.3V3.7a1.2 1.2 0 0 1 1.2-1.2z', 'M7 11.4h2'],
      disconnect: ['M3.2 3.2l9.6 9.6', 'M5.2 8.6a4.6 4.6 0 0 1 1.4-1', 'M9.8 6a7.5 7.5 0 0 1 3.4 1.6']
    }

    function ToolIcon({ name, size = 13 }) {
      const paths = ICON_PATHS[name]
      if (!paths) return null
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        'aria-hidden': true, focusable: false, style: { display: 'block', flex: 'none' }
      }, paths.map((d, index) => h('path', {
        key: index, d, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3,
        strokeLinecap: 'round', strokeLinejoin: 'round'
      })))
    }

    const iconForTool = (label, message) => {
      if (message.kind === 'back') return 'back'
      if (message.kind === 'home' || message.keycode === 3) return 'home'
      if (message.kind === 'app-switcher' || message.keycode === 187) return 'tasks'
      if (message.kind === 'volume-down' || message.keycode === 25) return 'vol-down'
      if (message.kind === 'volume-up' || message.keycode === 24) return 'vol-up'
      if (message.kind === 'power') return 'power'
      if (message.kind === 'rotate') return 'rotate'
      if (message.kind === 'notifications') return 'notifications'
      if (message.kind === 'control-center') return 'control'
      if (message.kind === 'fullscreen') return 'fullscreen'
      return null
    }

    const TOOL_GROUPS = [
      { id: 'nav', items: [['返回', { kind: 'back' }], ['Home', { kind: 'key', keycode: 3 }], ['任务', { kind: 'key', keycode: 187 }]] },
      { id: 'volume', items: [['音量-', { kind: 'key', keycode: 25 }], ['音量+', { kind: 'key', keycode: 24 }]] },
      { id: 'system', items: [['电源', { kind: 'power' }], ['旋转', { kind: 'rotate' }], ['通知', { kind: 'notifications' }]] },
      { id: 'view', items: [['全屏', { kind: 'fullscreen' }]] }
    ]
    const IOS_TOOL_GROUPS = [
      { id: 'nav', items: [['Home', { kind: 'home' }], ['任务', { kind: 'app-switcher' }]] },
      { id: 'volume', items: [['音量-', { kind: 'volume-down' }], ['音量+', { kind: 'volume-up' }]] },
      { id: 'system', items: [['电源', { kind: 'power' }], ['旋转', { kind: 'rotate' }], ['通知', { kind: 'notifications' }], ['控制', { kind: 'control-center' }]] },
      { id: 'view', items: [['全屏', { kind: 'fullscreen' }]] }
    ]
    const toolGroupsFor = (platform) => (platform === 'ios' ? IOS_TOOL_GROUPS : TOOL_GROUPS)

    /**
     * 一台已连接设备的独立视图：自己的 Worker/主线程引擎、AudioWorklet 出口、
     * 指针/输入法队列和卡片工具栏状态。它只向自己的 deviceId 发送控制。
     */
    function DeviceViewport({
      deviceId,
      session,
      focused,
      isFocused,
      visible,
      interactive = true,
      tabId,
      audioOn,
      ensureAudioContext,
      onFocus,
      ensureActive,
      onRuntime,
      onDisconnect,
      register,
      fullscreen,
      onExitFullscreen,
      windowSize,
      onResizeWindow,
      onResetWindow
    }) {
      const [meta, setMeta] = useState({ ...session, state: 'running' })
      const [stats, setStats] = useState({ fps: 0 })
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [controlError, setControlError] = useState('')
      const [preedit, setPreedit] = useState('')
      const [epoch, setEpoch] = useState(0)
      const [canvasReady, setCanvasReady] = useState(false)
      const [videoMode, setVideoMode] = useState(false)
      const [renderMode, setRenderMode] = useState('')
      const [resizing, setResizing] = useState(false)

      const cardRef = useRef(null)
      const canvasRef = useRef(null)
      const boxRef = useRef(null)
      const typingRef = useRef(null)
      const videoRef = useRef(null)
      const resizeRef = useRef(null)
      const viewportObserverRef = useRef(null)
      const engineRef = useRef(null)
      const hostStreamsRef = useRef(new Map())
      const noteTimerRef = useRef(0)
      const composingRef = useRef(false)
      const armedRef = useRef(false)
      const sizeRef = useRef({ width: 1080, height: 1920 })
      const geometryRef = useRef(null)
      const pointerRef = useRef({ down: false, x: 0, y: 0, lastMove: 0, startX: 0, startY: 0, startedAt: 0, maxDist: 0 })
      const manualTextRef = useRef(null)
      const audioRef = useRef({ node: null, failed: false, starting: false, attached: false })
      const aliveRef = useRef(0)
      const controlQueue = useRef(Promise.resolve())
      const controlPending = useRef(0)
      const platformRef = useRef(session.platform || 'android')
      const videoPortRef = useRef(Number(session.videoPort) || 0)
      const running = meta.state === 'running'
      const runningRef = useRef(false)
      runningRef.current = running && visible && interactive
      const interactiveRef = useRef(interactive)
      interactiveRef.current = interactive
      const focusedRef = useRef(focused)
      focusedRef.current = focused
      const audioOnRef = useRef(audioOn)
      audioOnRef.current = audioOn

      const maxWindowWidth = useCallback(() => {
        const grid = cardRef.current?.parentElement
        const width = grid?.getBoundingClientRect?.().width
        return Math.max(MIN_WINDOW_WIDTH, Math.floor(width > 0 ? width : MAX_WINDOW_WIDTH))
      }, [])
      const maxWindowHeight = useCallback(() => {
        const cardTop = Number(cardRef.current?.getBoundingClientRect?.().top) || 0
        const viewport = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : MAX_WINDOW_HEIGHT
        // 只使用当前真实可见的剩余高度，保留 8px 呼吸空间；放大后不把底部把柄挤出视口。
        const room = viewport - Math.max(0, cardTop) - 8
        return Math.max(MIN_WINDOW_HEIGHT, Math.floor(room > 0 ? room : MIN_WINDOW_HEIGHT))
      }, [])

      /** 拖拽手柄：按下时记录真实显示尺寸，移动期间只改本卡片宽高，不碰会话/引擎。 */
      const beginResize = useCallback((event) => {
        if (fullscreen || !runningRef.current) return
        if (event.button != null && event.button !== 0) return
        const card = cardRef.current
        if (!card) return
        event.preventDefault()
        event.stopPropagation()
        const rect = card.getBoundingClientRect()
        const width = maxWindowWidth()
        const startWidth = Math.min(rect.width, width)
        const height = maxWindowHeight()
        const initial = normalizeWindowSize({ width: startWidth, height: rect.height }, width, height)
        if (!initial) return
        resizeRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          startWidth,
          startHeight: rect.height,
          maxWidth: width,
          maxHeight: height,
          last: initial,
          dirty: false
        }
        setResizing(true)
        onFocus?.(deviceId, false)
        try { event.currentTarget.focus?.({ preventScroll: true }) } catch {}
        try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch {}
      }, [deviceId, fullscreen, maxWindowHeight, maxWindowWidth, onFocus])

      const moveResize = useCallback((event) => {
        const state = resizeRef.current
        if (!state || state.pointerId !== event.pointerId) return
        const dx = event.clientX - state.startX
        const dy = event.clientY - state.startY
        if (!state.dirty && dx === 0 && dy === 0) return
        const next = normalizeWindowSize({
          width: state.startWidth + dx,
          height: state.startHeight + dy
        }, state.maxWidth, state.maxHeight)
        if (!next) return
        state.dirty = true
        if (sameWindowSize(next, state.last) && state.last !== null) return
        state.last = next
        onResizeWindow?.(deviceId, next, false)
      }, [deviceId, onResizeWindow])

      const finishResize = useCallback((event) => {
        const state = resizeRef.current
        if (!state || (event?.pointerId != null && state.pointerId !== event.pointerId)) return
        resizeRef.current = null
        setResizing(false)
        try {
          if (state.pointerId != null && event?.currentTarget?.hasPointerCapture?.(state.pointerId)) {
            event.currentTarget.releasePointerCapture?.(state.pointerId)
          }
        } catch {}
        if (state.dirty) onResizeWindow?.(deviceId, state.last, true)
      }, [deviceId, onResizeWindow])

      const onResizeKeyDown = useCallback((event) => {
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Home') {
          event.preventDefault()
          event.stopPropagation()
          onResetWindow?.(deviceId)
          return
        }
        const step = event.shiftKey ? 80 : 20
        let dx = 0
        let dy = 0
        if (event.key === 'ArrowLeft') dx = -step
        else if (event.key === 'ArrowRight') dx = step
        else if (event.key === 'ArrowUp') dy = -step
        else if (event.key === 'ArrowDown') dy = step
        else return
        const card = cardRef.current
        if (!card) return
        event.preventDefault()
        event.stopPropagation()
        const rect = card.getBoundingClientRect()
        const width = maxWindowWidth()
        const heightLimit = maxWindowHeight()
        const next = normalizeWindowSize({
          width: Math.min(rect.width, width) + dx,
          height: rect.height + dy
        }, width, heightLimit)
        if (next) onResizeWindow?.(deviceId, next, true)
      }, [deviceId, maxWindowHeight, maxWindowWidth, onResetWindow, onResizeWindow])

      const resetSize = useCallback((event) => {
        event?.preventDefault?.()
        event?.stopPropagation?.()
        resizeRef.current = null
        setResizing(false)
        onResetWindow?.(deviceId)
      }, [deviceId, onResetWindow])

      const directVideoUrl = useCallback((targetPlatform = platformRef.current, port = videoPortRef.current) => {
        if (!(port > 0)) return ''
        return targetPlatform === 'ios'
          ? `http://127.0.0.1:${port}/stream.bin`
          : `http://127.0.0.1:${port}/frames.bin`
      }, [])

      const postEngine = useCallback((message, transfer) => {
        const engine = engineRef.current
        if (!engine) return
        try { engine.post(message, transfer) } catch {}
      }, [])

      const abortHostStreams = useCallback(() => {
        for (const controller of hostStreamsRef.current.values()) {
          try { controller.abort() } catch {}
        }
        hostStreamsRef.current.clear()
      }, [])

      const ensureAudioSink = useCallback(async () => {
        const state = audioRef.current
        if (state.attached && state.node) return state.node.port
        if (state.failed || state.starting) return null
        state.starting = true
        try {
          const context = await ensureAudioContext()
          if (!context) throw new Error('AudioContext 不可用')
          const node = new AudioWorkletNode(context, 'dsh-pcm-sink', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
            processorOptions: { targetMs: AUDIO_TARGET_MS }
          })
          node.connect(context.destination)
          if (context.state === 'suspended') context.resume().catch(() => {})
          state.node = node
          state.attached = true
          return node.port
        } catch {
          state.failed = true
          return null
        } finally {
          state.starting = false
        }
      }, [ensureAudioContext])

      const layoutVideo = useCallback(() => {
        const video = videoRef.current
        const stage = boxRef.current
        const geometry = geometryRef.current
        if (!video || !stage || !geometry) return
        const box = stage.getBoundingClientRect()
        if (box.width <= 0 || box.height <= 0) return
        const sideways = Math.abs(geometry.rotation % 180) === 90
        const scale = Math.min(box.width / geometry.width, box.height / geometry.height)
        const displayW = geometry.width * scale
        const displayH = geometry.height * scale
        video.style.width = `${sideways ? displayH : displayW}px`
        video.style.height = `${sideways ? displayW : displayH}px`
        video.style.transform = geometry.rotation
          ? `translate(-50%, -50%) rotate(${geometry.rotation}deg)`
          : 'translate(-50%, -50%)'
      }, [])

      const handleEngineMessage = useCallback((message) => {
        if (!message) return
        aliveRef.current = Date.now()
        if (message.type === 'meta') {
          const payload = message.payload ?? {}
          if (payload.state === 'error' || payload.state === 'idle') {
            pointerRef.current.down = false
            geometryRef.current = null
            videoPortRef.current = 0
            typingRef.current?.blur()
            if (payload.error) setNotice(payload.error)
          }
          if (payload.videoPort) videoPortRef.current = payload.videoPort
          if (payload.platform) platformRef.current = payload.platform
          setMeta((previous) => ({ ...previous, ...payload }))
          return
        }
        if (message.type === 'render-mode') {
          const mode = message.mode === 'video' ? 'video' : 'canvas'
          setRenderMode(mode)
          setVideoMode(mode === 'video')
          if (mode === 'video' && videoRef.current?.srcObject && videoRef.current.paused) {
            videoRef.current.play().catch(() => {})
          }
          return
        }
        if (message.type === 'track') {
          const video = videoRef.current
          if (!video || !message.track) return
          video.muted = true
          video.srcObject = new MediaStream([message.track])
          setRenderMode('video')
          setVideoMode(true)
          video.play().catch(() => {})
          return
        }
        if (message.type === 'geometry') {
          geometryRef.current = message
          sizeRef.current = { width: message.width, height: message.height }
          setCanvasReady(true)
          layoutVideo()
          return
        }
        if (message.type === 'size') {
          sizeRef.current = { width: message.width, height: message.height }
          setCanvasReady(true)
          return
        }
        if (message.type === 'stats') {
          setStats({ fps: message.fps })
          return
        }
        if (message.type === 'note') {
          setControlError(message.message ?? '')
          clearTimeout(noteTimerRef.current)
          if (message.message) {
            noteTimerRef.current = setTimeout(() => setControlError(''), 5000)
          }
          return
        }
        if (message.type === 'error') {
          setError(message.message ?? '画面引擎异常')
          return
        }
        if (message.type === 'audio-start') {
          ensureAudioSink().then((port) => {
            if (port) postEngine({ type: 'audio-port', port }, [port])
            else postEngine({ type: 'audio-denied' })
          })
          return
        }
        if (message.type === 'host-control') {
          if (typeof message.url === 'string' && message.url.length > 0) {
            fetch(message.url, { method: 'POST', cache: 'no-store' }).catch(() => {})
          }
          return
        }
        if (message.type === 'host-stream-close') {
          const controller = hostStreamsRef.current.get(message.id)
          if (controller) {
            hostStreamsRef.current.delete(message.id)
            try { controller.abort() } catch {}
          }
          return
        }
        if (message.type === 'host-stream-open') {
          const { id, url } = message
          const previous = hostStreamsRef.current.get(id)
          if (previous) {
            hostStreamsRef.current.delete(id)
            try { previous.abort() } catch {}
          }
          const controller = new AbortController()
          hostStreamsRef.current.set(id, controller)
          ;(async () => {
            try {
              const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
              if (controller.signal.aborted || hostStreamsRef.current.get(id) !== controller) return
              if (!response.ok || !response.body) {
                postEngine({
                  type: 'host-stream-error', id, status: response.status,
                  message: `流连接失败（${response.status}）`
                })
                return
              }
              postEngine({ type: 'host-stream-open-ok', id, status: response.status })
              const reader = response.body.getReader()
              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                if (controller.signal.aborted || hostStreamsRef.current.get(id) !== controller) {
                  reader.cancel().catch(() => {})
                  return
                }
                if (!value || value.byteLength === 0) continue
                const bytes = value.byteOffset === 0 && value.byteLength === value.buffer.byteLength
                  ? value
                  : value.slice()
                postEngine({ type: 'host-stream-chunk', id, chunk: bytes }, [bytes.buffer])
              }
              if (!controller.signal.aborted && hostStreamsRef.current.get(id) === controller) {
                postEngine({ type: 'host-stream-end', id })
              }
            } catch (failure) {
              if (failure?.name === 'AbortError') return
              if (controller.signal.aborted || hostStreamsRef.current.get(id) !== controller) return
              postEngine({
                type: 'host-stream-error', id,
                message: failure?.message ?? '流连接失败'
              })
            } finally {
              if (hostStreamsRef.current.get(id) === controller) hostStreamsRef.current.delete(id)
            }
          })()
        }
      }, [ensureAudioSink, layoutVideo, postEngine])

      const handleEngineRef = useRef(handleEngineMessage)
      handleEngineRef.current = handleEngineMessage

      const spawnEngineWorker = useCallback(() => new Promise((resolve) => {
        if (typeof Worker === 'undefined') { resolve(null); return }
        const start = (source) => {
          let blobUrl = null
          let worker = null
          try {
            if (source) blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
            worker = new Worker(blobUrl ?? WORKER_URL)
          } catch {
            if (blobUrl) URL.revokeObjectURL(blobUrl)
            resolve(null)
            return
          }
          const cleanup = () => { if (blobUrl) URL.revokeObjectURL(blobUrl) }
          const timer = setTimeout(() => {
            worker.onmessage = null
            worker.terminate()
            cleanup()
            resolve(null)
          }, 4000)
          worker.onmessage = (event) => {
            if (event.data?.type !== 'ready') return
            clearTimeout(timer)
            resolve(worker)
          }
          worker.onerror = () => {
            clearTimeout(timer)
            worker.terminate()
            cleanup()
            if (source) { resolve(null); return }
            fetch(WORKER_URL, { cache: 'no-store' })
              .then((response) => (response.ok ? response.text() : null))
              .then((text) => { if (text) start(text); else resolve(null) })
              .catch(() => resolve(null))
          }
        }
        if (CUSTOM_HOST_SCHEME) {
          fetch(WORKER_URL, { cache: 'no-store' })
            .then((response) => (response.ok ? response.text() : null))
            .then((text) => { if (text) start(text); else resolve(null) })
            .catch(() => resolve(null))
          return
        }
        start(null)
      }), [])

      const openEngine = useCallback(async (signal) => {
        if (!engineRef.current) {
          const canvas = canvasRef.current
          if (!canvas) return
          aliveRef.current = Date.now()
          const worker = typeof canvas.transferControlToOffscreen === 'function'
            ? await spawnEngineWorker()
            : null
          if (signal.aborted) {
            worker?.terminate()
            return
          }
          audioRef.current.failed = false
          if (worker) {
            let offscreen = null
            try {
              offscreen = canvas.transferControlToOffscreen()
            } catch {
              worker.terminate()
              setEpoch((value) => value + 1)
              return
            }
            const engine = {
              mode: 'worker',
              worker,
              post: (message, transfer) => worker.postMessage(message, transfer ?? [])
            }
            worker.onmessage = (event) => handleEngineRef.current(event.data)
            worker.onerror = (event) => {
              abortHostStreams()
              engineRef.current = null
              try { worker.terminate() } catch {}
              setError(`画面引擎异常：${event.message ?? '未知错误'}`)
              setEpoch((value) => value + 1)
            }
            worker.postMessage({ type: 'init', canvas: offscreen }, [offscreen])
            engineRef.current = engine
          } else {
            const local = createMirrorEngine({
              canvas,
              post: (message) => handleEngineRef.current(message)
            })
            engineRef.current = { mode: 'main', local, post: (message) => local.handle(message) }
          }
          const video = videoRef.current
          if (video && typeof MediaStreamTrackGenerator === 'function') {
            let generator = null
            try {
              generator = new MediaStreamTrackGenerator({ kind: 'video' })
              video.muted = true
              video.srcObject = new MediaStream([generator])
              video.play().catch(() => {})
              const writable = generator.writable
              if (engineRef.current.mode === 'worker') {
                engineRef.current.post({ type: 'video-writable', writable }, [writable])
              } else {
                engineRef.current.post({ type: 'video-writable', writable })
              }
            } catch {
              try { generator?.stop?.() } catch {}
              if (video.srcObject) {
                for (const track of video.srcObject.getTracks()) { try { track.stop() } catch {} }
                video.srcObject = null
              }
            }
          }
        }
        aliveRef.current = Date.now()
        const toAbsolute = (path) => {
          try { return new URL(path, window.location.href).href } catch { return path }
        }
        const query = new URLSearchParams({ tabId, deviceId })
        postEngine({
          type: 'open',
          streamUrl: toAbsolute(`${STREAM_URL}?${query.toString()}`),
          controlUrl: toAbsolute(`${CONTROL_URL}?${query.toString()}`),
          directVideoUrl: directVideoUrl(),
          hostProxy: CUSTOM_HOST_SCHEME && engineRef.current?.mode === 'worker'
        })
        postEngine({
          type: 'mute',
          muted: !(interactiveRef.current && focusedRef.current && audioOnRef.current)
        })
        postEngine({ type: 'page', visible: document.visibilityState !== 'hidden' })
        const reportViewport = () => {
          const target = boxRef.current ?? canvasRef.current
          const box = target?.getBoundingClientRect()
          if (!box || box.width <= 0 || box.height <= 0) return
          postEngine({
            type: 'viewport',
            width: Math.round(box.width),
            height: Math.round(box.height),
            dpr: window.devicePixelRatio || 1
          })
        }
        reportViewport()
        viewportObserverRef.current?.disconnect()
        const observeTarget = boxRef.current ?? canvasRef.current
        if (typeof ResizeObserver === 'function' && observeTarget) {
          viewportObserverRef.current = new ResizeObserver(reportViewport)
          viewportObserverRef.current.observe(observeTarget)
        }
        window.addEventListener('resize', reportViewport, { signal })
        signal.addEventListener('abort', () => {
          viewportObserverRef.current?.disconnect()
          viewportObserverRef.current = null
        }, { once: true })
      }, [abortHostStreams, directVideoUrl, postEngine, spawnEngineWorker, tabId, deviceId])

      const closeEngine = useCallback(() => {
        abortHostStreams()
        setCanvasReady(false)
        setRenderMode('')
        try { engineRef.current?.post({ type: 'close' }) } catch {}
      }, [abortHostStreams])

      const stopEngine = useCallback(() => {
        abortHostStreams()
        const engine = engineRef.current
        engineRef.current = null
        setCanvasReady(false)
        const video = videoRef.current
        if (video?.srcObject) {
          for (const track of video.srcObject.getTracks()) { try { track.stop() } catch {} }
          video.srcObject = null
        }
        setVideoMode(false)
        setRenderMode('')
        const audio = audioRef.current
        if (audio.node) {
          try { audio.node.disconnect() } catch {}
          audio.node = null
        }
        audio.attached = false
        if (!engine) return
        try { engine.post({ type: 'close' }) } catch {}
        if (engine.worker) { try { engine.worker.terminate() } catch {} }
      }, [abortHostStreams])

      useEffect(() => {
        if (!running || !visible) return undefined
        const controller = new AbortController()
        openEngine(controller.signal).catch(() => {})
        return () => {
          controller.abort()
          closeEngine()
        }
      }, [running, visible, epoch, openEngine, closeEngine])

      useEffect(() => {
        if (!videoMode || !running) return undefined
        layoutVideo()
        if (videoRef.current?.srcObject && videoRef.current.paused) {
          videoRef.current.play().catch(() => {})
        }
        if (typeof ResizeObserver !== 'function' || !boxRef.current) return undefined
        const observer = new ResizeObserver(() => layoutVideo())
        observer.observe(boxRef.current)
        return () => observer.disconnect()
      }, [videoMode, running, canvasReady, layoutVideo])

      useEffect(() => {
        const wake = () => {
          aliveRef.current = Date.now()
          if (focusedRef.current && audioOnRef.current) {
            ensureAudioContext().then((context) => {
              if (context?.state === 'suspended') context.resume().catch(() => {})
            }).catch(() => {})
          }
          if (videoRef.current?.srcObject && videoRef.current.paused) {
            videoRef.current.play().catch(() => {})
          }
        }
        const sync = () => {
          const pageVisible = document.visibilityState !== 'hidden'
          if (pageVisible) wake()
          postEngine({ type: 'page', visible: pageVisible })
        }
        document.addEventListener('visibilitychange', sync)
        window.addEventListener('focus', wake)
        return () => {
          document.removeEventListener('visibilitychange', sync)
          window.removeEventListener('focus', wake)
        }
      }, [ensureAudioContext, postEngine])

      // 只让当前焦点设备的音频解除静音；切换焦点不重置或重建其他设备的音频流。
      useEffect(() => {
        postEngine({ type: 'mute', muted: !(interactive && focused && audioOn) })
        if (interactive && focused && audioOn) {
          ensureAudioContext().then((context) => {
            if (context?.state === 'suspended') context.resume().catch(() => {})
          }).catch(() => {})
        }
      }, [interactive, focused, audioOn, ensureAudioContext, postEngine])

      useEffect(() => {
        if (notice.length === 0) return undefined
        const timer = setTimeout(() => setNotice(''), 4000)
        return () => clearTimeout(timer)
      }, [notice])

      // 某台设备被切换为非焦点后，把键盘焦点还给 DSH，避免两台的键盘监听互相抢事件。
      useEffect(() => {
        if (focused) return
        armedRef.current = false
        try { typingRef.current?.blur?.() } catch {}
      }, [focused])

      const directControl = useCallback((message) => {
        const port = videoPortRef.current
        if (!(port > 0)) return null
        if (platformRef.current === 'android') {
          return { url: `http://127.0.0.1:${port}/control`, body: JSON.stringify(message) }
        }
        if (platformRef.current !== 'ios') return null
        if (message.kind === 'touch') {
          const coord = (value) => Math.round(clamp01(Number(value) || 0) * 65535)
          return {
            url: `http://127.0.0.1:${port}/touch`,
            body: JSON.stringify({
              type: message.action === 'up' ? 'release' : 'contact',
              x: coord(message.x), y: coord(message.y)
            })
          }
        }
        if (message.kind === 'scroll') {
          return {
            url: `http://127.0.0.1:${port}/key`,
            body: JSON.stringify({
              scroll: {
                x: message.x ?? 0.5, y: message.y ?? 0.5,
                dx: message.dx ?? 0, dy: message.dy ?? 0
              }
            })
          }
        }
        if (message.kind === 'key') {
          const usages = iosKeycodeToHidUsages(Number(message.keycode), Number(message.metastate) || 0)
          if (!usages) return null
          return { url: `http://127.0.0.1:${port}/key`, body: JSON.stringify({ tap: usages }) }
        }
        if (message.kind === 'text') {
          const taps = []
          for (const char of String(message.text ?? '')) {
            const usages = iosCharToHidUsages(char)
            if (usages) taps.push(usages)
          }
          if (taps.length === 0) return null
          return {
            url: `http://127.0.0.1:${port}/key`,
            body: JSON.stringify(taps.length === 1 ? { tap: taps[0] } : { taps })
          }
        }
        return null
      }, [])

      const reportManual = useCallback((descriptor, startedAt, finishedAt, ok, errorCode) => {
        if (!descriptor) return
        void reportManualHistory(deviceId, descriptor, { startedAt, finishedAt, ok: ok === true, errorCode })
      }, [deviceId])

      /** 连续键入的字符合并成一条“输入文本（N 字符）”，不记录文本内容。 */
      const queueManualText = useCallback((message, pending, startedAt) => {
        const len = Array.from(String(message?.text ?? '')).length
        if (len <= 0) return
        const current = manualTextRef.current ?? { count: 0, startedAt, promises: [], timer: 0 }
        if (current.count === 0) current.startedAt = startedAt
        current.count += len
        current.promises.push(Promise.resolve(pending).then((ok) => ok === true, () => false))
        if (current.timer) clearTimeout(current.timer)
        current.timer = setTimeout(() => {
          if (manualTextRef.current !== current) return
          manualTextRef.current = null
          Promise.all(current.promises).then((results) => {
            const ok = results.length > 0 && results.every(Boolean)
            reportManual({ action: 'input-text', title: '输入文本', summary: `输入文本（${current.count} 字符）` }, current.startedAt, Date.now(), ok, ok ? undefined : 'CONTROL_REJECTED')
          })
        }, 700)
        manualTextRef.current = current
      }, [reportManual])

      /** 触摸从按下到抬起只记一条：点击/长按/滑动；控制未被接受时如实记失败。 */
      const finishManualGesture = useCallback((gesture, end, pending) => {
        if (!gesture) return
        const finishedAt = Date.now()
        const durationMs = Math.max(0, finishedAt - (Number(gesture.startedAt) || finishedAt))
        const descriptor = manualGestureSummary(gesture, end, { durationMs, maxDistancePx: gesture.maxDist || 0, size: sizeRef.current })
        const fail = () => reportManual(descriptor, gesture.startedAt || finishedAt, finishedAt, false, 'CONTROL_REJECTED')
        Promise.resolve(pending).then((ok) => {
          if (ok === true) reportManual(descriptor, gesture.startedAt || finishedAt, finishedAt, true)
          else fail()
        }, fail)
      }, [reportManual])

      const sendControl = useCallback((message) => {
        const startedAt = Date.now()
        const params = new URLSearchParams({ tabId, deviceId })
        for (const [key, value] of Object.entries(message)) {
          if (value === undefined || value === null) continue
          params.set(key, String(value))
        }
        const droppable = message.kind === 'touch' && message.action === 'move'
        if (droppable && controlPending.current > 2) return controlQueue.current
        controlPending.current += 1
        const direct = directControl(message)
        const descriptor = manualControlSummary(message, sizeRef.current)
        controlQueue.current = controlQueue.current
          .then(async () => {
            if (direct) {
              try {
                const response = await fetch(direct.url, {
                  method: 'POST',
                  headers: { 'content-type': 'text/plain' },
                  body: direct.body,
                  cache: 'no-store',
                  signal: AbortSignal.timeout(1500)
                })
                await response.text().catch(() => {})
                if (response.ok) {
                  setControlError('')
                  return true
                }
              } catch {}
            }
            // 回退到宿主转发前，先确保宿主焦点已指向本设备。
            // 非焦点设备（例如切换前残留在途的 pointerup）绝不能在此反向抢焦点。
            if (!isFocused(deviceId)) return false
            await ensureActive(deviceId)
            const response = await fetch(`${BASE}/control?${params.toString()}`, {
              method: 'POST',
              cache: 'no-store',
              signal: AbortSignal.timeout(1500)
            })
            if (response.status === 409) {
              setControlError('')
              return false
            }
            if (!response.ok) throw new Error(`控制指令被拒绝（${response.status}）`)
            const data = await response.json().catch(() => ({}))
            if (data && data.ok === false) throw new Error(data.error ?? '设备未接受指令')
            setControlError('')
            return true
          })
          .catch((failure) => {
            if (failure?.name !== 'AbortError') setControlError(failure.message ?? '控制失败')
            return false
          })
          .finally(() => { controlPending.current -= 1 })
        const pending = controlQueue.current
        if (message.kind === 'text') queueManualText(message, pending, startedAt)
        else if (descriptor) {
          const fail = () => reportManual(descriptor, startedAt, Date.now(), false, 'CONTROL_REJECTED')
          Promise.resolve(pending).then((ok) => {
            if (ok === true) reportManual(descriptor, startedAt, Date.now(), true)
            else fail()
          }, fail)
        }
        return pending
      }, [deviceId, directControl, ensureActive, isFocused, queueManualText, reportManual, tabId])

      const sendText = useCallback((value) => {
        if (typeof value !== 'string' || value.length === 0) return
        for (let offset = 0; offset < value.length; offset += 1000) {
          sendControl({ kind: 'text', text: value.slice(offset, offset + 1000) })
        }
      }, [sendControl])

      /** 焦点离开本设备前补发一次触摸抬起，避免原设备停在按住状态。 */
      const releaseTouch = useCallback(() => {
        const pointer = pointerRef.current
        if (!pointer.down) return Promise.resolve()
        pointer.down = false
        const gesture = { ...pointer }
        try {
          if (pointer.id != null && canvasRef.current?.hasPointerCapture?.(pointer.id)) {
            canvasRef.current.releasePointerCapture(pointer.id)
          }
        } catch {}
        const pending = sendControl({ kind: 'touch', action: 'up', x: pointer.x, y: pointer.y })
        finishManualGesture(gesture, { x: pointer.x, y: pointer.y }, pending)
        return pending
      }, [sendControl, finishManualGesture])

      // 换入口只失去交互权：补发一次抬手并释放键盘/组合输入，不关闭引擎，也不重置焦点和选择。
    const wasInteractiveRef = useRef(interactive)
    useEffect(() => {
      const was = wasInteractiveRef.current
      wasInteractiveRef.current = interactive
      if (!was || interactive) return
      armedRef.current = false
      void releaseTouch()
      setPreedit('')
      try { typingRef.current?.blur?.() } catch {}
    }, [interactive, releaseTouch])

    const ensureAudioNow = useCallback(() => {
        ensureAudioContext().then((context) => {
          if (context?.state === 'suspended') context.resume().catch(() => {})
        }).catch(() => {})
      }, [ensureAudioContext])

      /** 画布内的归一化坐标，考虑 object-fit: contain 的留黑边。 */
      const toDevice = useCallback((event, allowOutside = false) => {
        const stage = boxRef.current
        if (!stage) return null
        const rect = stage.getBoundingClientRect()
        const { width, height } = sizeRef.current
        const scale = Math.min(rect.width / width, rect.height / height)
        const displayWidth = width * scale
        const displayHeight = height * scale
        const offsetX = (rect.width - displayWidth) / 2
        const offsetY = (rect.height - displayHeight) / 2
        if (!(displayWidth > 0 && displayHeight > 0)) return null
        const rawX = (event.clientX - rect.left - offsetX) / displayWidth
        const rawY = (event.clientY - rect.top - offsetY) / displayHeight
        const ios = platformRef.current === 'ios'
        if (ios && !allowOutside && (rawX < 0 || rawX > 1 || rawY < 0 || rawY > 1)) return null
        const x = clamp01(rawX)
        const y = clamp01(rawY)
        switch (ios ? geometryRef.current?.rotation : 0) {
          case 90: return { x: y, y: 1 - x }
          case 180: return { x: 1 - x, y: 1 - y }
          case 270: return { x: 1 - y, y: x }
          default: return { x, y }
        }
      }, [])

      useEffect(() => {
        const canvas = boxRef.current
        if (!canvas) return undefined
        const onPointerDown = (event) => {
          if (!runningRef.current) return
          if (event.target?.closest?.('.dpm-btn')) return
          // 先切换当前操作设备；这一步只改显示和输入焦点，不连接也不断开。
          onFocus(deviceId, false)
          armedRef.current = true
          if (platformRef.current === 'ios' && event.button !== 0) return
          const point = toDevice(event)
          if (!point) return
          if (pointerRef.current.down) {
            const previous = { ...pointerRef.current }
            const pending = sendControl({ kind: 'touch', action: 'up', x: previous.x, y: previous.y })
            finishManualGesture(previous, { x: previous.x, y: previous.y }, pending)
            pointerRef.current.down = false
          }
          if (platformRef.current === 'ios') {
            const active = document.activeElement
            if (active && isForeignEditable(active) && typeof active.blur === 'function') active.blur()
            if (document.activeElement !== canvas) {
              try { canvas.focus({ preventScroll: true }) } catch {}
            }
          } else {
            setTimeout(() => { try { typingRef.current?.focus({ preventScroll: true }) } catch {} }, 0)
          }
          ensureAudioNow()
          try { canvas.setPointerCapture?.(event.pointerId) } catch {}
          pointerRef.current = { down: true, id: event.pointerId, x: point.x, y: point.y, lastMove: 0, startX: point.x, startY: point.y, startedAt: Date.now(), maxDist: 0 }
          sendControl({ kind: 'touch', action: 'down', ...point })
        }
        const onPointerMove = (event) => {
          if (!runningRef.current || !pointerRef.current.down) return
          if (platformRef.current === 'ios' && event.pointerId !== pointerRef.current.id) return
          const point = toDevice(event, true)
          if (!point) return
          const now = performance.now()
          if (now - pointerRef.current.lastMove < 12) return
          pointerRef.current.lastMove = now
          const width = Number(sizeRef.current?.width) || 1080
          const height = Number(sizeRef.current?.height) || 1920
          const distance = Math.hypot((point.x - pointerRef.current.startX) * width, (point.y - pointerRef.current.startY) * height)
          if (distance > (pointerRef.current.maxDist || 0)) pointerRef.current.maxDist = distance
          pointerRef.current.x = point.x
          pointerRef.current.y = point.y
          sendControl({ kind: 'touch', action: 'move', ...point })
        }
        const onPointerUp = (event) => {
          if (!runningRef.current || !pointerRef.current.down) return
          if (platformRef.current === 'ios' && event.pointerId != null && event.pointerId !== pointerRef.current.id) return
          const point = (event.type === 'pointerup' ? toDevice(event, true) : null) ?? { x: pointerRef.current.x, y: pointerRef.current.y }
          const captureId = pointerRef.current.id
          const gesture = { ...pointerRef.current }
          pointerRef.current.down = false
          try {
            if (captureId != null && canvas.hasPointerCapture?.(captureId)) {
              canvas.releasePointerCapture?.(captureId)
            }
          } catch {}
          const pending = sendControl({ kind: 'touch', action: 'up', ...point })
          finishManualGesture(gesture, point, pending)
        }
        let wheelAcc = { dx: 0, dy: 0, x: 0.5, y: 0.5 }
        let wheelFlushing = false
        const flushWheel = () => {
          if (wheelFlushing || (!wheelAcc.dx && !wheelAcc.dy)) return
          const take = (value) => Math.max(-8, Math.min(8, value))
          const dx = take(wheelAcc.dx)
          const dy = take(wheelAcc.dy)
          wheelAcc.dx -= dx
          wheelAcc.dy -= dy
          wheelFlushing = true
          sendControl({ kind: 'scroll', x: wheelAcc.x, y: wheelAcc.y, dx, dy })
            .finally(() => {
              wheelFlushing = false
              if (wheelAcc.dx || wheelAcc.dy) flushWheel()
            })
        }
        const onWheel = (event) => {
          if (!runningRef.current) return
          onFocus(deviceId, false)
          const point = toDevice(event)
          if (!point) return
          const perUnit = event.deltaMode === 1 ? 16 : 1
          event.preventDefault()
          const dx = (-event.deltaX * perUnit) / 100
          const dy = (-event.deltaY * perUnit) / 100
          if (!dx && !dy) return
          wheelAcc.x = point.x
          wheelAcc.y = point.y
          if (platformRef.current === 'ios') {
            const [mx, my] = ({ 90: [dy, -dx], 180: [-dx, -dy], 270: [-dy, dx] })[geometryRef.current?.rotation] ?? [dx, dy]
            wheelAcc.dx += mx
            wheelAcc.dy += my
          } else {
            wheelAcc.dx += dx
            wheelAcc.dy += dy
          }
          wheelAcc.dx = Math.max(-40, Math.min(40, wheelAcc.dx))
          wheelAcc.dy = Math.max(-40, Math.min(40, wheelAcc.dy))
          if (pointerRef.current.down) return
          flushWheel()
        }
        const onDocumentPointerDown = (event) => {
          if (!canvas.contains?.(event.target)) armedRef.current = false
        }
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointermove', onPointerMove)
        canvas.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointercancel', onPointerUp)
        canvas.addEventListener('lostpointercapture', onPointerUp)
        window.addEventListener('pointerup', onPointerUp)
        window.addEventListener('pointercancel', onPointerUp)
        window.addEventListener('blur', onPointerUp)
        canvas.addEventListener('wheel', onWheel, { passive: false })
        document.addEventListener('pointerdown', onDocumentPointerDown, true)
        return () => {
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointermove', onPointerMove)
          canvas.removeEventListener('pointerup', onPointerUp)
          canvas.removeEventListener('pointercancel', onPointerUp)
          canvas.removeEventListener('lostpointercapture', onPointerUp)
          window.removeEventListener('pointerup', onPointerUp)
          window.removeEventListener('pointercancel', onPointerUp)
          window.removeEventListener('blur', onPointerUp)
          canvas.removeEventListener('wheel', onWheel)
          document.removeEventListener('pointerdown', onDocumentPointerDown, true)
        }
      }, [deviceId, ensureAudioNow, finishManualGesture, onFocus, sendControl, toDevice])

      const onKeyDown = useCallback((event) => {
        // 只有当前获得焦点的设备可以消费键盘；其余设备即使仍在解码，也会直接忽略事件。
        if (!isFocused()) return
        const ios = platformRef.current === 'ios'
        if (!running || (!ios && fullscreen)) return
        if (event.isComposing || composingRef.current || event.keyCode === 229) return
        if (ios) {
          if (!armedRef.current || isForeignEditable(event.target)) return
        } else if (event.target !== typingRef.current) {
          return
        }
        if (ios && event.ctrlKey && !event.altKey && !event.metaKey && event.code === 'Space') {
          sendControl({ kind: 'key', keycode: 58, metastate: 0 })
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (event.ctrlKey || event.altKey || event.metaKey) {
          const modifierState =
            (event.shiftKey ? 0x1 : 0) |
            (event.altKey ? 0x02 : 0) |
            (event.ctrlKey ? 0x1000 : 0) |
            (event.metaKey ? 0x10000 : 0)
          const combo = LETTER_OR_DIGIT[event.key.toLowerCase()]
          if (combo !== undefined) {
            sendControl({ kind: 'key', keycode: combo, metastate: modifierState })
            event.preventDefault()
            event.stopPropagation()
            return
          }
        }
        if (event.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          if (ios) {
            sendControl({ kind: 'key', keycode: 111, metastate: 0 })
            event.preventDefault()
            event.stopPropagation()
            return
          }
          event.target.blur()
          event.preventDefault()
          return
        }
        const special = {
          Enter: 66, NumpadEnter: 66, Backspace: 67, Delete: 112, Tab: 61,
          ' ': 62, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22,
          Home: 122, End: 123, PageUp: 92, PageDown: 93, Insert: 124
        }
        const metastate =
          (event.shiftKey ? 0x1 : 0) |
          (event.altKey ? 0x02 : 0) |
          (event.ctrlKey ? 0x1000 : 0) |
          (event.metaKey ? 0x10000 : 0)
        if (special[event.key] !== undefined) {
          sendControl({ kind: 'key', keycode: special[event.key], metastate })
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (event.key.length === 1) {
          event.preventDefault()
          event.stopPropagation()
          sendControl({ kind: 'text', text: event.key })
        }
      }, [fullscreen, isFocused, running, sendControl])

      useEffect(() => {
        if (!running) return undefined
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
      }, [onKeyDown, running])

      const armInput = useCallback(() => {
        armedRef.current = true
        if (platformRef.current === 'ios') {
          const active = document.activeElement
          if (active && isForeignEditable(active) && typeof active.blur === 'function') active.blur()
          try { boxRef.current?.focus({ preventScroll: true }) } catch {}
        } else {
          try { typingRef.current?.focus({ preventScroll: true }) } catch {}
        }
      }, [])

      const rebuildAudio = useCallback(async () => {
        if (!runningRef.current) return
        setControlError('')
        try {
          await ensureAudioContext().then((context) => {
            if (context?.state === 'suspended') return context.resume()
          }).catch(() => {})
          postEngine({ type: 'audio-reset' })
          await ensureActive(deviceId)
          const params = new URLSearchParams({ tabId, deviceId, kind: 'audio-reset' })
          const response = await fetch(`${BASE}/control?${params.toString()}`, {
            method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(8000)
          })
          if (response.status === 409) return
          if (!response.ok) throw new Error(`重建音频失败（${response.status}）`)
          const data = await response.json().catch(() => ({}))
          if (data && data.ok === false) throw new Error(data.error ?? '音频流重建失败')
        } catch (failure) {
          setControlError(failure.message ?? '重建音频失败')
        }
      }, [deviceId, ensureActive, ensureAudioContext, postEngine, tabId])

      const resetPicture = useCallback(() => postEngine({ type: 'reset' }), [postEngine])
      const enterFullscreen = useCallback(() => {
        try { boxRef.current?.requestFullscreen?.()?.catch?.(() => {}) } catch {}
      }, [])
      const exitFullscreenDom = useCallback(() => {
        try { if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {}) } catch {}
      }, [])

      useEffect(() => {
        register(deviceId, {
          send: sendControl,
          reset: resetPicture,
          rebuildAudio,
          arm: armInput,
          releaseTouch,
          enterFullscreen,
          exitFullscreenDom
        })
        return () => register(deviceId, null)
      }, [armInput, deviceId, enterFullscreen, exitFullscreenDom, rebuildAudio, register, releaseTouch, resetPicture, sendControl])

      useEffect(() => {
        onRuntime(deviceId, {
          running,
          state: meta.state,
          platform: meta.platform || session.platform || 'android',
          audio: meta.audio,
          rotation: meta.rotation,
          mode: meta.mode,
          renderMode,
          fps: stats.fps
        })
      }, [deviceId, meta.audio, meta.mode, meta.platform, meta.rotation, meta.state, onRuntime, platformRef, renderMode, running, session.platform, stats.fps])

      // 卸载时停止自己的引擎、音频节点与指针定时器；共享 AudioContext 由父面板统一收尾。
      useEffect(() => () => {
        stopEngine()
        clearTimeout(noteTimerRef.current)
        try { audioRef.current.node?.disconnect() } catch {}
        audioRef.current.node = null
        audioRef.current.attached = false
      }, [stopEngine])

      useEffect(() => () => {
        onRuntime(deviceId, null)
      }, [deviceId, onRuntime])

      useEffect(() => {
        if (!running || !visible) return undefined
        const timer = setInterval(() => {
          if (!engineRef.current) return
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          if (Date.now() - aliveRef.current < 12000) return
          stopEngine()
          setEpoch((value) => value + 1)
        }, 4000)
        return () => clearInterval(timer)
      }, [running, stopEngine, visible])

      const deviceName = meta.deviceName || session.deviceName
        || (session.model ? String(session.model).replace(/_/g, ' ') : '')
        || (String(session.serial || '').startsWith('wifi:') ? 'iPhone (Wi-Fi)' : '')
        || session.serial || deviceId
      const platformLabel = (meta.platform || session.platform) === 'ios' ? 'iOS' : '安卓'
      const size = sizeRef.current
      const noticeParts = [controlError, notice, error].filter(Boolean)
      const noticeTone = error || controlError ? 'dpm-device-card__notice dpm-device-card__notice--error' : 'dpm-device-card__notice'
      const stageClass = fullscreen ? 'dpm-stage dpm-stage--fullscreen' : (running ? 'dpm-stage dpm-stage--running' : 'dpm-stage')
      const cardClass = [
        'dpm-device-card',
        focused ? 'dpm-device-card--focused' : '',
        windowSize ? 'dpm-device-card--resized' : '',
        resizing ? 'dpm-device-card--resizing' : ''
      ].filter(Boolean).join(' ')

      return h('div', {
        ref: cardRef,
        className: cardClass,
        'data-device-id': deviceId,
        'data-focused': focused ? 'true' : 'false',
        'data-window-size': windowSize ? `${windowSize.width}x${windowSize.height}` : 'auto',
        'data-resizing': resizing ? 'true' : 'false',
        style: windowSize ? { width: windowSize.width, height: windowSize.height } : undefined
      }, [
        h('div', {
          key: 'head',
          className: 'dpm-device-card__head',
          title: focused ? '当前操作设备' : '点击切换为当前操作设备',
          onClick: () => onFocus(deviceId, true)
        }, [
          h('span', {
            key: 'dot',
            className: running ? 'dpm-status__dot dpm-status__dot--live' : 'dpm-status__dot'
          }),
          h('div', { key: 'title', className: 'dpm-device-card__title' }, [
            h('span', { key: 'name', className: 'dpm-device-card__name' }, deviceName),
            h('span', { key: 'meta', className: 'dpm-device-card__meta' },
              `${platformLabel} · ${size.width}×${size.height} · ${stats.fps}fps`),
            focused ? h('span', { key: 'badge', className: 'dpm-device-card__badge' }, '当前操作') : null
          ]),
          h('div', { key: 'actions', className: 'dpm-device-card__actions' }, [
            windowSize ? h('button', {
              key: 'reset-size',
              type: 'button',
              className: 'dpm-btn dpm-btn--compact dpm-btn--icon',
              title: '恢复默认窗口大小（自适应布局）',
              'aria-label': '恢复默认窗口大小',
              onClick: resetSize
            }, h(ToolIcon, { key: 'icon', name: 'rebuild', size: 11 })) : null,
            h('button', {
              key: 'disconnect',
              type: 'button',
              className: 'dpm-btn dpm-btn--compact dpm-btn--disconnect',
              title: '只断开这台设备，其他设备的投屏保持连接',
              onClick: (event) => {
                event.stopPropagation()
                onDisconnect(deviceId)
              }
            }, [
              h(ToolIcon, { key: 'icon', name: 'unlink', size: 11 }),
              h('span', { key: 'text' }, '断开')
            ])
          ])
        ]),
        noticeParts.length > 0 ? h('div', { key: 'notice', className: noticeTone }, noticeParts.join(' · ')) : null,
          h('div', {
            key: 'stage',
          ref: boxRef,
          tabIndex: -1,
          'data-render-mode': running ? (renderMode || 'pending') : 'idle',
          ...(fullscreen ? { 'data-window-drag-exclude': '' } : {}),
          className: stageClass
        }, [
          h('textarea', {
            key: 'keyboard',
            ref: typingRef,
            'aria-hidden': true,
            tabIndex: -1,
            onKeyDown,
            onInput: (event) => {
              if (event.nativeEvent?.isComposing || composingRef.current) return
              const value = event.target.value
              if (value.length === 0) return
              event.target.value = ''
              sendText(value)
            },
            onCompositionStart: () => {
              composingRef.current = true
              setPreedit('')
            },
            onCompositionUpdate: (event) => setPreedit(event.data ?? ''),
            onCompositionEnd: (event) => {
              composingRef.current = false
              setPreedit('')
              const value = event.data ?? event.target.value ?? ''
              event.target.value = ''
              if (value.length > 0) sendText(value)
            },
            onBlur: () => {
              composingRef.current = false
              setPreedit('')
            },
            style: {
              position: 'absolute', left: '12%', bottom: '16%', width: '60%', height: 1,
              padding: 0, margin: 0, border: 'none', outline: 'none', background: 'transparent',
              color: 'transparent', opacity: 1, resize: 'none', caretColor: 'transparent',
              cursor: 'default', zIndex: 2,
              display: platformRef.current === 'ios' || !running ? 'none' : 'block'
            }
          }),
          h('video', {
            key: `video-${epoch}`,
            ref: videoRef,
            muted: true,
            autoPlay: true,
            playsInline: true,
            style: {
              position: 'absolute', left: '50%', top: '50%', objectFit: 'contain', borderRadius: 0,
              display: running && videoMode && canvasReady ? 'block' : 'none',
              transform: 'translate(-50%, -50%)', pointerEvents: 'none'
            }
          }),
          h('canvas', {
            key: `canvas-${epoch}`,
            ref: canvasRef,
            tabIndex: -1,
            onKeyDown,
            style: {
              width: '100%', height: '100%', objectFit: 'contain',
              display: running && canvasReady && !videoMode ? 'block' : 'none',
              touchAction: 'none', outline: 'none'
            }
          }),
          running && preedit.length > 0 ? h('div', {
            key: 'ime',
            style: {
              position: 'absolute', left: '50%', bottom: '17%', transform: 'translateX(-50%)',
              maxWidth: 'calc(100% - 24px)', padding: '4px 12px', borderRadius: 8,
              background: 'rgba(24, 27, 34, 0.88)', backdropFilter: 'blur(10px)',
              border: '0.5px solid rgba(255, 255, 255, 0.18)', color: '#f3f5f8',
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)', fontSize: 13, lineHeight: 1.4,
              letterSpacing: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
              pointerEvents: 'none', zIndex: 3
            }
          }, preedit) : null,
          fullscreen ? h('button', {
            key: 'exit-fullscreen',
            className: 'dpm-btn dpm-exit',
            onClick: onExitFullscreen
          }, [
            h(ToolIcon, { key: 'icon', name: 'exit-fullscreen', size: 13 }),
            h('span', { key: 'text' }, '退出全屏')
          ]) : null,
          running ? null : h('div', {
            key: 'hint',
            className: 'dpm-hint'
          }, h('div', { className: 'dpm-empty-device' }, [
            h('div', { key: 'badge', className: 'dpm-empty-device__badge' }, h(ToolIcon, { name: 'phone', size: 18 })),
            h('div', { key: 'text', className: 'dpm-empty-device__text' }, `${deviceName} 的投屏会话已结束`)
          ]))
        ]),
        fullscreen ? null : h('div', { key: 'resize-bar', className: 'dpm-resize-bar' }, [
          h('span', { key: 'hint', className: 'dpm-resize-bar__hint' },
            windowSize
              ? `窗口 ${windowSize.width}×${windowSize.height} · 拖动右下角调整`
              : '拖动右下角调整窗口大小'),
          h('button', {
            key: 'grip',
            type: 'button',
            className: `dpm-resize-grip${resizing ? ' dpm-resize-grip--active' : ''}`,
            'aria-label': `调整 ${deviceName} 投屏窗口大小`,
            title: '拖动调整宽高；方向键微调（按住 Shift 每次 80px）；Enter 或双击恢复默认',
            onPointerDown: beginResize,
            onPointerMove: moveResize,
            onPointerUp: finishResize,
            onPointerCancel: finishResize,
            onLostPointerCapture: finishResize,
            onDoubleClick: resetSize,
            onKeyDown: onResizeKeyDown
          })
        ])
      ])
    }
    const displayNameOf = (info) => info?.deviceName
      || (info?.model ? String(info.model).replace(/_/g, ' ') : '')
      || (String(info?.serial || '').startsWith('wifi:') ? 'iPhone (Wi-Fi)' : '')
      || info?.serial || info?.deviceId || '设备'

    function SessionPlaceholder({ session, onDisconnect, busy }) {
      const state = session.state
      const description = state === 'connecting'
        ? '正在建立这台设备的投屏会话…'
        : state === 'recovering'
          ? (session.error ? `${session.error}；系统正在自动重连，其他设备不受影响。` : '连接中断，系统正在自动重连；其他设备不受影响。')
          : '会话准备中…'
      return h('div', {
        className: 'dpm-device-card dpm-placeholder',
        'data-device-id': session.deviceId,
        'data-state': state
      }, [
        h('span', { key: 'dot', className: 'dpm-status__dot dpm-status__dot--busy' }),
        h('div', { key: 'title', className: 'dpm-placeholder__title' }, displayNameOf(session)),
        h('div', { key: 'desc', className: 'dpm-placeholder__desc' }, description),
        h('button', {
          key: 'disconnect',
          type: 'button',
          className: 'dpm-btn dpm-btn--compact dpm-btn--disconnect',
          disabled: Boolean(busy),
          onClick: () => onDisconnect(session.deviceId)
        }, '断开这台设备')
      ])
    }

    /**
     * 唯一工作区：侧栏与中心页共享同一设备、会话、连接与操作状态。
     * 宿主视图只订阅快照；连接单飞、状态轮询、自动打开消费与最终资源释放都在这里。
     */
    function createPhoneWorkspace(options = {}) {
      const fetchImpl = options.fetchImpl || ((...args) => fetch(...args))
      const setIntervalImpl = options.setIntervalImpl || ((fn, ms) => setInterval(fn, ms))
      const clearIntervalImpl = options.clearIntervalImpl || ((id) => clearInterval(id))
      const setTimeoutImpl = options.setTimeoutImpl || ((fn, ms) => setTimeout(fn, ms))
      const clearTimeoutImpl = options.clearTimeoutImpl || ((id) => clearTimeout(id))
      // 页面关闭/刷新时 React 不保证执行 effect cleanup，直接用页面生命周期事件兜底发送断开。
      const eventTarget = options.eventTarget || (typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : null)
      let pageHideListener = null
      const clientId = options.clientId || 'easy-control-phone-workspace'
      let state = {
        status: null, sessions: [], activeId: null, runtimes: {}, revisions: {},
        busy: '', error: '', notice: '', platform: 'android', serial: '',
        quality: 1600, audioOn: true, audioRebuilding: false, autoConnecting: false,
        pairing: false, pairAddress: '', pairCode: '', pairNote: '', pairConnect: '',
        iosAddressOpen: false, iosAddress: '', iosToolBusy: false, fullscreenId: null,
        ownerId: null, runtimeHostId: null, hostCount: 0, visibleHostCount: 0,
        windowSizes: options.initialWindowSizes || loadWindowSizes()
      }
      let disposed = false
      let demandActive = false
      let statusTimer = null
      let noticeTimer = null
      let unsubscribeAuto = null
      let refreshSeq = 0
      let epoch = 0
      let busySeq = 0
      let hostSeq = 0
      let platformTouched = false
      let activation = null
      let iosToolPending = false
      let audioContext = null
      let audioModulePromise = null
      const listeners = new Set()
      const flights = new Map()
      const ownedIds = new Set()
      const controllers = new Map()
      const hosts = new Map()
      // 主面板切回会话以打开右侧栏时存在“旧宿主已卸载、新宿主下一帧挂载”的短暂交接空档。
      const cleanupHolds = new Set()
      const runtimeSlots = new Map()
      const busyTokens = new Set()
      let publicApi = null
      let runtimeRoot = null
      let runtimeContainer = null
      let runtimeGeneration = 0
      const preferredSerial = { android: '', ios: '' }
      const getState = () => state
      const emit = () => {
        if (disposed) return
        for (const listener of [...listeners]) { try { listener(state) } catch {} }
      }
      const set = (patch) => {
        if (disposed) return false
        let changed = false
        for (const key of Object.keys(patch)) if (!Object.is(state[key], patch[key])) { changed = true; break }
        if (!changed) return false
        state = { ...state, ...patch }
        emit()
        return true
      }
      const subscribe = (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }
      const beginBusy = (label) => {
        const token = ++busySeq
        busyTokens.add(token)
        set({ busy: label })
        return token
      }
      const endBusy = (token) => {
        busyTokens.delete(token)
        if (disposed) return
        if (busyTokens.size === 0) set({ busy: '' })
      }
      const showNotice = (message) => {
        if (noticeTimer != null) { clearTimeoutImpl(noticeTimer); noticeTimer = null }
        set({ notice: message })
        if (message) noticeTimer = setTimeoutImpl(() => {
          noticeTimer = null
          if (state.notice === message) set({ notice: '' })
        }, 3000)
      }
      const update = (patch) => { set(patch) }
      const requestJson = async (path, init = {}) => {
        const response = await fetchImpl(BASE + path, init)
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error ?? ('请求失败（' + response.status + '）'))
        return data
      }
      const post = (path, body, init = {}) => requestJson(path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}), ...init
      })

      const ensureAudioContext = () => {
        try {
          if (!audioContext && typeof AudioContext !== 'undefined') {
            audioContext = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
          }
          const context = audioContext
          if (!context) return Promise.reject(new Error('当前环境不支持音频'))
          if (context.state === 'suspended') context.resume().catch(() => {})
          if (!audioModulePromise) {
            audioModulePromise = (async () => {
              let loaded = false
              if (!CUSTOM_HOST_SCHEME) {
                try { await context.audioWorklet.addModule(WORKLET_URL); loaded = true } catch {}
              }
              if (!loaded) {
                const response = await fetchImpl(WORKLET_URL, { cache: 'no-store' })
                if (!response.ok) throw new Error('音频模块加载失败（' + response.status + '）')
                const source = await response.text()
                const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
                try { await context.audioWorklet.addModule(blobUrl) } finally { URL.revokeObjectURL(blobUrl) }
              }
            })()
            audioModulePromise.catch(() => { audioModulePromise = null })
          }
          return audioModulePromise.then(() => context)
        } catch (failure) { return Promise.reject(failure) }
      }
      const closeAudio = () => {
        try { audioContext?.close?.()?.catch?.(() => {}) } catch {}
        audioContext = null
        audioModulePromise = null
      }

      const pickSerialForPlatform = (allDevices, targetPlatform, currentSerial) => {
        const list = (allDevices ?? []).filter(
          (device) => (device.platform ?? 'android') === targetPlatform && device.state === 'device'
        )
        if (list.length === 0) return ''
        if (currentSerial && list.some((item) => item.serial === currentSerial)) return currentSerial
        const saved = preferredSerial[targetPlatform]
        if (saved && list.some((item) => item.serial === saved)) return saved
        return list[0].serial
      }

      const refresh = async () => {
        if (!demandActive || disposed) return
        const seq = ++refreshSeq
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        try {
          const response = await fetchImpl(BASE + '/status', { method: 'GET', cache: 'no-store', signal: controller?.signal })
          const data = await response.json()
          if (!response.ok) throw new Error(data.error ?? '状态读取失败')
          if (seq !== refreshSeq || !demandActive || disposed) return
          const rawList = Array.isArray(data.sessions) ? data.sessions : (data.session?.state === 'running' ? [data.session] : [])
          const list = rawList.filter((item) => item && item.state !== 'idle').map((item) => ({ ...item, deviceId: deviceKeyOf(item) }))
          const ids = new Set(list.map((item) => item.deviceId))
          const runtimes = {}
          for (const key of Object.keys(state.runtimes)) if (ids.has(key)) runtimes[key] = state.runtimes[key]
          let nextId = state.activeId
          const current = list.find((item) => item.deviceId === nextId)
          if (!current || current.state !== 'running') {
            const hostActive = list.find((item) => item.deviceId === data.activeId && item.state === 'running')
            nextId = hostActive?.deviceId ?? list.find((item) => item.state === 'running')?.deviceId ?? (current ? nextId : null)
          }
          if (nextId && data.activeId === nextId && (!activation || activation.id !== nextId)) {
            activation = { id: nextId, promise: Promise.resolve(true) }
          } else if (nextId !== state.activeId && nextId && data.activeId === nextId) {
            activation = { id: nextId, promise: Promise.resolve(true) }
          }
          if (!nextId) activation = null
          const allDevices = data.devices ?? []
          let activePlatform = state.platform
          if (!platformTouched) {
            const ready = allDevices.filter((device) => device.state === 'device')
            const currentReady = ready.some((device) => (device.platform ?? 'android') === activePlatform)
            if (!currentReady) {
              const other = activePlatform === 'android' ? 'ios' : 'android'
              if (ready.some((device) => (device.platform ?? 'android') === other)) activePlatform = other
            }
          }
          const patch = {
            status: data, autoConnecting: Boolean(data.autoConnecting), sessions: list, runtimes,
            activeId: nextId,
            fullscreenId: nextId && state.fullscreenId !== nextId ? null : state.fullscreenId
          }
          if (activePlatform !== state.platform) { patch.platform = activePlatform; patch.serial = pickSerialForPlatform(allDevices, activePlatform, '') }
          else patch.serial = pickSerialForPlatform(allDevices, activePlatform, state.serial)
          set(patch)
        } catch (failure) {
          if (seq !== refreshSeq || !demandActive || disposed || failure?.name === 'AbortError') return
          set({ error: failure?.message || '状态读取失败' })
        }
      }

      const activateNext = (deviceId) => {
        let request
        request = post('/activate', { deviceId }).then(() => {
          if (state.activeId === deviceId) activation = { id: deviceId, promise: Promise.resolve(true) }
          return true
        }).catch(() => {
          if (state.activeId === deviceId && activation?.promise === request) activation = null
          return false
        })
        activation = { id: deviceId, promise: request }
      }

      const focusDevice = (deviceId, arm = false) => {
        if (!deviceId) return Promise.resolve(false)
        const previousId = state.activeId
        if (previousId && previousId !== deviceId) controllers.get(previousId)?.api?.releaseTouch?.()
        set({ activeId: deviceId })
        const pending = activation
        if (pending && pending.id === deviceId) {
          if (arm) setTimeoutImpl(() => controllers.get(deviceId)?.api?.arm?.(), 0)
          return pending.promise
        }
        const requestEpoch = epoch
        let request
        request = post('/activate', { deviceId }).then((data) => {
          if (requestEpoch === epoch && state.activeId === deviceId) activation = { id: deviceId, promise: Promise.resolve(true) }
          return Boolean(data?.activeId === deviceId || data?.session)
        }).catch((failure) => {
          if (requestEpoch === epoch && state.activeId === deviceId && activation?.promise === request) {
            activation = null
            set({ error: failure.message ?? '切换当前设备失败' })
          }
          return false
        })
        activation = { id: deviceId, promise: request }
        if (arm) setTimeoutImpl(() => controllers.get(deviceId)?.api?.arm?.(), 0)
        return request
      }

      const ensureActive = (deviceId) => {
        if (state.activeId !== deviceId) return focusDevice(deviceId, false)
        const pending = activation
        if (pending && pending.id === deviceId) return pending.promise
        return focusDevice(deviceId, false)
      }

      const connectTarget = ({
        targetPlatform, targetSerial, maxSize, manualAddress, syncSelection = true
      } = {}) => {
        if (!targetPlatform || !targetSerial) return Promise.resolve(null)
        const flightKey = targetPlatform + ':' + targetSerial
        if (flights.has(flightKey)) return flights.get(flightKey)
        ensureAudioContext().catch(() => {})
        const token = beginBusy('正在连接…')
        set({ error: '', notice: '' })
        const requestEpoch = epoch
        const promise = (async () => {
          try {
            const result = await post('/connect', {
              platform: targetPlatform, serial: targetSerial, maxSize, tabId: clientId,
              iosWirelessHost: manualAddress
            })
            if (requestEpoch !== epoch || disposed || !demandActive || !result?.session) {
              if (result?.session) {
                const staleId = deviceKeyOf(result.session)
                if (requestEpoch !== epoch || !demandActive) void post('/disconnect', { deviceId: staleId, tabId: clientId }, { keepalive: true }).catch(() => {})
              }
              return null
            }
            const info = { ...result.session, state: 'running', deviceId: deviceKeyOf(result.session) }
            const finalId = info.deviceId
            const finalSerial = info.serial || targetSerial
            ownedIds.add(finalId)
            refreshSeq += 1
            const previous = state.sessions
            const index = previous.findIndex((item) => item.deviceId === finalId)
            const next = previous.slice()
            if (index >= 0) next[index] = { ...previous[index], ...info, deviceId: finalId, state: 'running' }
            else next.push(info)
            preferredSerial[targetPlatform] = finalSerial
            activation = { id: finalId, promise: Promise.resolve(true) }
            set({
              sessions: next, activeId: finalId,
              platform: targetPlatform, serial: syncSelection ? finalSerial : state.serial,
              revisions: { ...state.revisions, [finalId]: (state.revisions[finalId] || 0) + 1 },
              ...(manualAddress ? { iosAddressOpen: false } : {})
            })
            if (manualAddress) void refresh()
            return info
          } catch (failure) {
            if (requestEpoch === epoch && !disposed) set({ error: failure.message ?? '连接失败' })
            return null
          } finally {
            if (flights.get(flightKey) === promise) flights.delete(flightKey)
            endBusy(token)
          }
        })()
        flights.set(flightKey, promise)
        return promise
      }

      const disconnectDevice = async (deviceId) => {
        if (!deviceId) return false
        refreshSeq += 1
        const token = beginBusy('正在断开…')
        set({ error: '' })
        const wasOwned = ownedIds.delete(deviceId)
        try {
          await post('/disconnect', { deviceId, tabId: clientId })
          if (disposed || !demandActive) return true
          controllers.delete(deviceId)
          const remaining = state.sessions.filter((item) => item.deviceId !== deviceId)
          const runtimes = { ...state.runtimes }
          delete runtimes[deviceId]
          const patch = {
            sessions: remaining, runtimes,
            fullscreenId: state.fullscreenId === deviceId ? null : state.fullscreenId
          }
          let next = null
          if (state.activeId === deviceId) {
            next = remaining.find((item) => item.state === 'running')?.deviceId ?? null
            patch.activeId = next
            activation = null
          }
          set(patch)
          if (next) activateNext(next)
          await refresh()
          return true
        } catch (failure) {
          if (wasOwned && !disposed && demandActive) ownedIds.add(deviceId)
          if (!disposed) set({ error: failure.message ?? '断开失败' })
          return false
        } finally { endBusy(token) }
      }

      const reconnectActive = (size) => {
        const current = state.sessions.find((item) => item.deviceId === state.activeId)
        if (!current || current.state !== 'running') return Promise.resolve(null)
        return connectTarget({ targetPlatform: current.platform, targetSerial: current.serial, maxSize: size ?? state.quality, syncSelection: false })
      }

      const enterFullscreen = (deviceId) => {
        if (!deviceId) return
        set({ fullscreenId: deviceId })
        controllers.get(deviceId)?.api?.enterFullscreen?.()
      }
      const exitFullscreen = () => {
        const id = state.activeId || state.fullscreenId
        set({ fullscreenId: null })
        if (id) controllers.get(id)?.api?.exitFullscreenDom?.()
        try { if (typeof document !== 'undefined' && document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {}) } catch {}
        syncRuntimeMount()
      }

      const sendActive = (message) => {
        const id = state.activeId
        if (!id) return Promise.resolve()
        if (message.kind === 'fullscreen') { enterFullscreen(id); return Promise.resolve() }
        const api = controllers.get(id)?.api
        if (!api) return Promise.resolve()
        const activePlatform = state.runtimes[id]?.platform || state.sessions.find((item) => item.deviceId === id)?.platform || state.platform
        if (activePlatform === 'ios' && ['app-switcher', 'rotate'].includes(message.kind)) {
          if (iosToolPending) return Promise.resolve()
          iosToolPending = true
          set({ iosToolBusy: true })
          return Promise.resolve(api.send(message)).finally(() => { iosToolPending = false; set({ iosToolBusy: false }) })
        }
        return Promise.resolve(api.send(message))
      }

      const rebuildActiveAudio = async () => {
        if (state.audioRebuilding || !state.activeId) return
        set({ audioRebuilding: true })
        try { await controllers.get(state.activeId)?.api?.rebuildAudio?.() } finally { set({ audioRebuilding: false }) }
      }

      const setQuality = (value) => {
        if (state.quality === value) return
        set({ quality: value })
        const current = state.sessions.find((item) => item.deviceId === state.activeId)
        if (current?.state === 'running') void reconnectActive(value)
      }
      const setAudioOn = (next) => {
        set({ audioOn: next })
        if (next) ensureAudioContext().then((context) => { if (context?.state === 'suspended') context.resume().catch(() => {}) }).catch(() => {})
      }
      const setTarget = (serial) => { preferredSerial[state.platform] = serial; set({ serial }) }
      const switchPlatform = (next) => {
        if (state.busy || next === state.platform) return
        platformTouched = true
        set({ platform: next, serial: pickSerialForPlatform(state.status?.devices ?? [], next, ''), pairing: false, iosAddressOpen: false, error: '' })
      }

      const closePairing = () => set({ pairing: false, pairAddress: '', pairCode: '', pairNote: '', pairConnect: '' })
      const togglePairing = () => set({ pairing: !state.pairing, pairNote: '', pairConnect: '', error: '' })
      const pairDevice = async () => {
        const address = state.pairAddress.trim(); const code = state.pairCode.trim()
        if (!address || code.length !== 6) return
        const token = beginBusy('正在配对…'); set({ error: '', pairNote: '' })
        try {
          const result = await post('/adb/pair', { address, code })
          if (result.address) {
            preferredSerial.android = result.address
            set({ pairing: false, pairAddress: '', pairCode: '', pairNote: '', pairConnect: '', serial: result.address })
            await refresh()
            showNotice('已配对并连上：' + result.address)
          } else {
            set({ pairCode: '', pairConnect: '', pairNote: result.error ?? '配对成功。把无线调试页面上的 IP:端口 填到下面，点连接。' })
          }
        } catch (failure) { set({ error: failure.message ?? '配对失败' }) } finally { endBusy(token) }
      }
      const connectPairAddress = async () => {
        const address = state.pairConnect.trim()
        if (!address) return
        const token = beginBusy('正在连接…'); set({ error: '' })
        try {
          await post('/adb/connect', { address })
          preferredSerial.android = address
          set({ pairing: false, pairNote: '', pairConnect: '', serial: address })
          await refresh()
          showNotice('已连上：' + address)
        } catch (failure) { set({ error: failure.message ?? '连接失败' }) } finally { endBusy(token) }
      }

      const toWireless = async () => {
        const active = state.sessions.find((item) => item.deviceId === state.activeId && item.state === 'running')
        const targetPlatform = active?.platform ?? state.platform
        const targetSerial = active?.serial ?? state.serial
        if (!targetSerial || targetSerial.includes(':') || state.busy) return
        const wasRunning = Boolean(active)
        const token = beginBusy(targetPlatform === 'ios' ? '正在配对并验证无线地址，请勿拔线…' : '正在切到无线…')
        set({ error: '', notice: '' })
        try {
          if (wasRunning && targetPlatform !== 'ios') {
            const stopped = await disconnectDevice(active.deviceId)
            if (!stopped || state.sessions.some((item) => item.deviceId === active.deviceId)) return
            set({ busy: '正在切到无线…' })
          }
          const result = await post('/adb/tcpip', { platform: targetPlatform, serial: targetSerial })
          if (targetPlatform === 'ios') {
            showNotice(result.directReady ? '无线地址已验证：拔掉数据线后，选中 iPhone (Wi-Fi) 再点「连接」' : 'USB 配对完成，但无线隧道未验证：' + (result.wirelessError || '未取得可验证的无线地址') + '。请保留 USB，或用「手填地址」试连。')
            await refresh(); return
          }
          preferredSerial.android = result.address
          if (targetPlatform === state.platform) set({ serial: result.address })
          if (wasRunning) {
            set({ busy: '正在连接无线…' })
            const info = await connectTarget({ targetPlatform: 'android', targetSerial: result.address, maxSize: state.quality, syncSelection: true })
            if (info) showNotice('已切到无线：' + result.address + '，可以拔掉数据线')
          } else showNotice('已配置无线连接，可以拔掉数据线后点「连接」')
          await refresh()
        } catch (failure) { set({ error: failure.message ?? '切换无线失败' }); await refresh() } finally { endBusy(token) }
      }

      const dropWireless = async (wirelessPlatform, wirelessAddress) => {
        if (!wirelessAddress || state.busy) return
        const token = beginBusy('正在断开…'); set({ error: '', notice: '' })
        try {
          await post('/adb/disconnect', { platform: wirelessPlatform, address: wirelessAddress })
          refreshSeq += 1
          const removed = state.sessions.filter((item) => item.platform === wirelessPlatform && item.serial === wirelessAddress)
          const remaining = state.sessions.filter((item) => !(item.platform === wirelessPlatform && item.serial === wirelessAddress))
          const runtimes = { ...state.runtimes }
          const removedIds = new Set(removed.map((item) => item.deviceId))
          for (const item of removed) { controllers.delete(item.deviceId); ownedIds.delete(item.deviceId); delete runtimes[item.deviceId] }
          const patch = { sessions: remaining, runtimes }
          if (removedIds.has(state.fullscreenId)) patch.fullscreenId = null
          if (removedIds.has(state.activeId)) {
            const next = remaining.find((entry) => entry.state === 'running')?.deviceId ?? null
            patch.activeId = next
            if (next) activateNext(next); else activation = null
          }
          if (removed.length > 0) set(patch)
          showNotice('已断开无线连接')
          await refresh()
        } catch (failure) { set({ error: failure.message ?? '断开无线失败' }) } finally { endBusy(token) }
      }

      const handleAutoOpen = (request) => {
        if (disposed || !demandActive || !request || !request.platform || !request.serial) return
        const existing = state.sessions.find((item) => (item.platform === request.platform && item.serial === request.serial) || item.deviceId === request.deviceId)
        const choose = () => { preferredSerial[request.platform] = request.serial; set({ platform: request.platform, serial: request.serial }) }
        if (existing && existing.state === 'running') { choose(); if (state.activeId !== existing.deviceId) void focusDevice(existing.deviceId, false); return }
        if (existing && existing.state === 'connecting') { choose(); return }
        if (flights.has(request.platform + ':' + request.serial)) { choose(); return }
        choose()
        void connectTarget({ targetPlatform: request.platform, targetSerial: request.serial, maxSize: state.quality, syncSelection: true }).catch(() => {})
      }

      const resetActivePicture = () => {
        const id = state.activeId
        if (id) controllers.get(id)?.api?.reset?.()
      }
      const registerController = (deviceId, api, token) => {
        if (api === null) {
          if (controllers.get(deviceId)?.token === token) controllers.delete(deviceId)
        } else controllers.set(deviceId, { api, token })
      }
      const updateRuntime = (deviceId, runtime, token) => {
        if (runtime === null) {
          const current = state.runtimes[deviceId]
          if (!current || current.__token === token) {
            if (!(deviceId in state.runtimes)) return
            const next = { ...state.runtimes }; delete next[deviceId]; set({ runtimes: next })
          }
          return
        }
        const prev = state.runtimes[deviceId]
        if (prev && prev.__token === token && Object.keys(runtime).every((key) => prev[key] === runtime[key])) return
        set({ runtimes: { ...state.runtimes, [deviceId]: { ...runtime, __token: token } } })
      }

      const visibleHosts = () => [...hosts.values()].filter((host) => host.visible)
      const pickOwner = () => visibleHosts().sort((a, b) => b.seq - a.seq)[0]?.id ?? null
      const syncDemand = () => {
        const active = !disposed && visibleHosts().length > 0
        if (active && !demandActive) {
          demandActive = true
          unsubscribeAuto = subscribeAutoOpen(handleAutoOpen)
          statusTimer = setIntervalImpl(() => { void refresh() }, 3000)
          void refresh()
        } else if (!active && demandActive) {
          demandActive = false
          if (statusTimer != null) clearIntervalImpl(statusTimer)
          statusTimer = null
          try { unsubscribeAuto?.() } catch {}
          unsubscribeAuto = null
          refreshSeq += 1
        }
      }
      const finalCleanup = (disposing = false) => {
        epoch += 1
        refreshSeq += 1
        demandActive = false
        if (statusTimer != null) clearIntervalImpl(statusTimer)
        statusTimer = null
        if (noticeTimer != null) clearTimeoutImpl(noticeTimer)
        noticeTimer = null
        try { unsubscribeAuto?.() } catch {}
        unsubscribeAuto = null
        for (const hold of cleanupHolds) {
          hold.closed = true
          if (hold.timer != null) clearTimeoutImpl(hold.timer)
        }
        cleanupHolds.clear()
        const ids = [...ownedIds]
        ownedIds.clear(); flights.clear(); controllers.clear(); busyTokens.clear()
        activation = null; iosToolPending = false
        closeAudio()
        state = {
          ...state, status: null, sessions: [], activeId: null, runtimes: {}, revisions: {},
          busy: '', error: '', notice: '', autoConnecting: false, pairing: false,
          pairAddress: '', pairCode: '', pairNote: '', pairConnect: '', iosAddressOpen: false,
          iosAddress: '', iosToolBusy: false, audioRebuilding: false, fullscreenId: null,
          ownerId: null, runtimeHostId: null, hostCount: hosts.size, visibleHostCount: visibleHosts().length
        }
        runtimeSlots.clear()
        disposeRuntimeRoot()
        publicApi = disposing ? null : publicApi
        if (disposing) {
          disposed = true
          if (eventTarget && pageHideListener) {
            try { eventTarget.removeEventListener('pagehide', pageHideListener) } catch {}
            pageHideListener = null
          }
          listeners.clear()
        } else emit()
        for (const deviceId of ids) {
          void post('/disconnect', { deviceId, tabId: clientId }, { keepalive: true }).catch(() => {})
        }
      }
      const syncOwner = (preferred) => {
        const visible = visibleHosts()
        let ownerId = preferred && visible.some((host) => host.id === preferred) ? preferred : state.ownerId
        if (!ownerId || !visible.some((host) => host.id === ownerId)) ownerId = pickOwner()
        set({ ownerId, hostCount: hosts.size, visibleHostCount: visible.length })
        syncRuntimeMount()
      }
      const registerHost = ({ id, kind, tabId = null }) => {
        if (disposed || !id) return () => {}
        const host = { id, kind: kind || 'center', tabId, seq: ++hostSeq, visible: false }
        hosts.set(id, host)
        // 新宿主已经接上，交接保护完成使命；即使等待超时也不会再误触发清理。
        for (const hold of [...cleanupHolds]) {
          hold.closed = true
          if (hold.timer != null) clearTimeoutImpl(hold.timer)
          cleanupHolds.delete(hold)
        }
        set({ hostCount: hosts.size })
        return () => {
          if (hosts.get(id) !== host) return
          hosts.delete(id)
          if (hosts.size === 0) {
            if (cleanupHolds.size > 0) syncOwner(null)
            else finalCleanup()
          } else { syncOwner(null); syncDemand() }
        }
      }
      const setHostVisible = (id, visible) => {
        const host = hosts.get(id)
        if (!host || disposed) return
        const next = Boolean(visible)
        if (host.visible === next) { syncOwner(null); return }
        host.visible = next
        if (next) host.seq = ++hostSeq
        syncOwner(next ? id : null)
        syncDemand()
      }
      const activateHost = (id) => {
        const host = hosts.get(id)
        if (!host || !host.visible || disposed) return false
        host.seq = ++hostSeq
        syncOwner(id)
        return true
      }
      const releaseHost = (id) => {
        const host = hosts.get(id)
        if (!host) return
        hosts.delete(id)
        if (hosts.size === 0) {
          if (cleanupHolds.size > 0) syncOwner(null)
          else finalCleanup()
        } else { syncOwner(null); syncDemand() }
      }
      const releaseSidebarTab = (tabId) => {
        for (const host of [...hosts.values()]) if (host.kind === 'sidebar' && host.tabId === tabId) releaseHost(host.id)
      }
      const dispose = () => { if (!disposed) { hosts.clear(); finalCleanup(true) } }
      /** 抬手给正在切换宿主的调用方：保留会话与轮询，新宿主登记即解除；超时或显式释放后若仍无宿主才清理。 */
      const holdCleanup = (ms = 2000) => {
        if (disposed) return () => {}
        const hold = { closed: false, timer: null }
        const release = () => {
          if (hold.closed) return
          hold.closed = true
          if (hold.timer != null) clearTimeoutImpl(hold.timer)
          cleanupHolds.delete(hold)
          if (!disposed && hosts.size === 0) finalCleanup()
        }
        hold.timer = setTimeoutImpl(release, Math.max(0, Number(ms) || 0))
        cleanupHolds.add(hold)
        return release
      }
      /**
       * 持久运行根只创建一次，由工作区而不是入口渲染。容器搬到当前活跃宿主即可换入口，
       * React 根及其中的设备实例、Worker、音频节点保持不动；没有可显示槽位时只摘离 DOM，不卸载。
       */
      const getRuntimeRenderer = () => {
        if (options.runtimeRenderer) return options.runtimeRenderer
        try { return require('react-dom/client') } catch {}
        try { return require('react-dom') } catch {}
        return null
      }
      const disposeRuntimeRoot = () => {
        const root = runtimeRoot
        const container = runtimeContainer
        runtimeGeneration += 1
        runtimeRoot = null
        runtimeContainer = null
        if (!root) return
        try { container?.remove?.() } catch {}
        const unmount = () => { try { root.unmount?.() } catch {} }
        if (options.deferRuntimeUnmount === false) unmount()
        else if (typeof queueMicrotask === 'function') queueMicrotask(unmount)
        else Promise.resolve().then(unmount)
      }
      const syncRuntimeMount = () => {
        if (!runtimeContainer) return
        // 原生全屏期间搬移节点会强制退出全屏；保留原位，退出全屏后立即对齐新宿主。
        if (typeof document !== 'undefined' && document.fullscreenElement && runtimeContainer.contains?.(document.fullscreenElement)) return
        const host = state.ownerId ? hosts.get(state.ownerId) : null
        const target = host && host.visible ? runtimeSlots.get(host.id)?.node || null : null
        const targetId = target ? host.id : null
        if (target) {
          try { if (runtimeContainer.parentNode !== target) target.appendChild(runtimeContainer) } catch {}
        } else {
          try { runtimeContainer.remove?.() } catch {}
        }
        if (state.runtimeHostId !== targetId) set({ runtimeHostId: targetId })
      }
      const attachRuntimeSlot = (hostId, node) => {
        if (disposed || !hostId || !node) return () => {}
        const slot = { hostId, node }
        runtimeSlots.set(hostId, slot)
        if (!runtimeRoot) {
          const renderer = getRuntimeRenderer()
          const doc = options.runtimeDocument || (typeof document !== 'undefined' ? document : null)
          if (renderer && doc && typeof doc.createElement === 'function') {
            try {
              runtimeContainer = doc.createElement('div')
              runtimeContainer.className = 'dpm-runtime-root'
              runtimeContainer.setAttribute('data-runtime-root', clientId)
              const root = typeof renderer.createRoot === 'function' ? renderer.createRoot(runtimeContainer) : renderer(runtimeContainer)
              if (root && typeof root.render === 'function') {
                runtimeRoot = root
                runtimeGeneration += 1
                root.render(h(PhoneRuntimeLayer, { workspace: publicApi }))
              } else runtimeContainer = null
            } catch { runtimeRoot = null; runtimeContainer = null }
          }
        }
        syncRuntimeMount()
        return () => {
          if (runtimeSlots.get(hostId) === slot) runtimeSlots.delete(hostId)
          syncRuntimeMount()
        }
      }
      const resizeWindow = (deviceId, next, commit = true) => {
        if (!deviceId) return false
        const normalized = normalizeWindowSize(next)
        if (!normalized) return false
        const previous = state.windowSizes?.[deviceId]
        if (sameWindowSize(previous, normalized)) {
          if (commit) saveWindowSizes(state.windowSizes || {})
          return true
        }
        const windowSizes = { ...(state.windowSizes || {}), [deviceId]: normalized }
        set({ windowSizes })
        if (commit) saveWindowSizes(windowSizes)
        return true
      }
      const resetWindow = (deviceId) => {
        if (!deviceId || !state.windowSizes || !(deviceId in state.windowSizes)) return false
        const windowSizes = { ...state.windowSizes }
        delete windowSizes[deviceId]
        set({ windowSizes })
        saveWindowSizes(windowSizes)
        return true
      }
      if (eventTarget) {
        pageHideListener = (event) => {
          // 进入往返缓存时页面仍可恢复，不释放；真正离开页面才终止并断开自己拥有的会话。
          if ((event && event.persisted) || disposed || (hosts.size === 0 && cleanupHolds.size === 0)) return
          hosts.clear()
          finalCleanup(true)
        }
        try { eventTarget.addEventListener('pagehide', pageHideListener) } catch { pageHideListener = null }
      }

      publicApi = {
        clientId, getState, subscribe, update,
        refresh, focusDevice, ensureActive, connectTarget, disconnectDevice, reconnectActive,
        enterFullscreen, exitFullscreen, sendActive, rebuildActiveAudio, setQuality, setAudioOn,
        setTarget, switchPlatform, closePairing, togglePairing, pairDevice, connectPairAddress,
        toWireless, dropWireless, resetActivePicture, registerController, updateRuntime,
        registerHost, setHostVisible, activateHost, releaseHost, releaseSidebarTab, holdCleanup, dispose, ensureAudioContext,
        attachRuntimeSlot, resizeWindow, resetWindow
      }
      return publicApi
    }

    /**
 * 独立的持久运行层：由工作区挂载一次，承载所有设备卡片和 DeviceViewport。
 * 宿主入口只决定它挂在哪个槽位；入口卸载/切换不会破坏这里的组件实例。
 */
function PhoneRuntimeLayer({ workspace }) {
  const [, forceTick] = useState(0)
  useEffect(() => workspace.subscribe(() => forceTick((value) => value + 1)), [workspace])
  const runtimeTokenRef = useRef(null)
  if (runtimeTokenRef.current === null) runtimeTokenRef.current = {}
  const runtimeToken = runtimeTokenRef.current
  const register = useCallback((deviceId, api) => workspace.registerController(deviceId, api, runtimeToken), [runtimeToken, workspace])
  const onRuntime = useCallback((deviceId, runtime) => workspace.updateRuntime(deviceId, runtime, runtimeToken), [runtimeToken, workspace])
  const isFocused = useCallback((deviceId) => workspace.getState().activeId === deviceId, [workspace])
  const ensureActive = useCallback((deviceId) => workspace.ensureActive(deviceId), [workspace])
  const onFocus = useCallback((deviceId, arm = false) => workspace.focusDevice(deviceId, arm), [workspace])
  const onDisconnect = useCallback((deviceId) => workspace.disconnectDevice(deviceId), [workspace])
  const onResizeWindow = useCallback((deviceId, next, commit = true) => workspace.resizeWindow(deviceId, next, commit), [workspace])
  const onResetWindow = useCallback((deviceId) => workspace.resetWindow(deviceId), [workspace])
  const state = workspace.getState()
  const { sessions, activeId, windowSizes = {}, audioOn, fullscreenId, busy, ownerId, runtimeHostId } = state
  const interactive = Boolean(ownerId && runtimeHostId === ownerId)
  const single = sessions.length === 1
  const hasSizedCards = sessions.some((item) => item.state === 'running' && Boolean(windowSizes[item.deviceId]))
  const gridClass = single ? 'dpm-grid dpm-grid--single' : 'dpm-grid dpm-grid--multi' + (hasSizedCards ? ' dpm-grid--multi--resizable' : '')
  const cards = sessions.map((item) => {
    if (item.state !== 'running') {
      return h(SessionPlaceholder, {
        key: item.deviceId + ':placeholder', session: item, onDisconnect, busy
      })
    }
    const id = item.deviceId
    return h(DeviceViewport, {
      key: id + ':' + (state.revisions[id] || 0),
      deviceId: id,
      session: item,
      focused: activeId === id,
      isFocused,
      visible: true,
      interactive,
      tabId: workspace.clientId,
      audioOn,
      ensureAudioContext: workspace.ensureAudioContext,
      onFocus,
      ensureActive,
      onRuntime,
      onDisconnect,
      register,
      fullscreen: fullscreenId === id,
      onExitFullscreen: workspace.exitFullscreen,
      windowSize: windowSizes[id] ?? null,
      onResizeWindow,
      onResetWindow
    })
  })
  return h('div', {
    className: 'dpm-runtime-layer ' + gridClass,
    'data-runtime-owner': ownerId || '',
    'data-runtime-attached': runtimeHostId || '',
    'data-runtime-interactive': interactive ? 'true' : 'false'
  }, cards)
}

/** 侧栏底部操作历史：仅侧栏视图启用；中心页继续使用自己的「最近操作」。 */
    /** 操作历史的唯一数据入口：两侧共用同一控制器、轮询与操作语义。 */
    function usePhoneHistoryFeed({ visible = true, pollMs = 5000 } = {}) {
      const [feed, setFeed] = useState({ records: [], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false })
      const controllerRef = useRef(null)
      if (controllerRef.current === null) controllerRef.current = createHistoryController({ onChange: setFeed })
      const controller = controllerRef.current
      const refresh = useCallback(() => controller.load(), [controller])
      const loadMore = useCallback(() => controller.loadMore(), [controller])
      const clear = useCallback(() => controller.clear(), [controller])
      useEffect(() => {
        if (!visible) return undefined
        void controller.load()
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          void controller.load()
        }, pollMs)
        return () => clearInterval(timer)
      }, [controller, visible, pollMs])
      return { ...feed, refresh, loadMore, clear }
    }

    function PhoneHistoryPanel({ visible, pollMs = 5000 }) {
      const feed = usePhoneHistoryFeed({ visible, pollMs })
      return PhoneHistory({
        records: feed.records, total: feed.total, enabled: feed.enabled,
        loading: feed.loading, loadingMore: feed.loadingMore, error: feed.error, clearing: feed.clearing,
        onRefresh: feed.refresh, onLoadMore: feed.loadMore, onClear: feed.clear
      })
    }

    /**
     * 侧栏与中心页共用的同一套操作台视图。会话与状态全部来自 workspace（唯一实例）；
     * 只有活跃主机为该设备挂载 DeviceViewport/Worker/音频/指针监听，另一入口显示同步状态并可即时接管。
     */
    function PhoneWorkspaceView({ workspace, hostId, visible, showHistory = false, embedded = false }) {
      const [, setTick] = useState(0)
      useEffect(() => workspace.subscribe(() => setTick((value) => value + 1)), [workspace])
      const state = workspace.getState()
      const {
        status, sessions, activeId, runtimes, revisions, fullscreenId, busy, error, notice,
        platform, serial, audioOn, audioRebuilding, quality, autoConnecting, pairing,
        pairAddress, pairCode, pairNote, pairConnect, iosAddressOpen, iosAddress, iosToolBusy, ownerId,
        windowSizes = {}
      } = state
      // 展示所需的派生值都由共享快照计算，不复制一份可变状态。
      const activeSession = sessions.find((item) => item.deviceId === activeId)
      const selectedSession = sessions.find((item) => item.platform === platform && item.serial === serial)
      const selectedRunning = selectedSession && (selectedSession.state === 'running' || selectedSession.state === 'connecting') ? selectedSession : null
      const selectedRecovering = selectedSession?.state === 'recovering' ? selectedSession : null
      const dropTargetSession = [activeSession, selectedSession].find((item) => item && (item.state === 'running' || item.state === 'recovering') && String(item.serial || '').includes(':'))
      const androidWireless = platform === 'android' ? (status?.devices ?? []).filter((device) => (device.platform ?? 'android') === 'android' && device.serial.includes(':')) : []
      const wirelessAddress = dropTargetSession?.serial || (platform === 'ios' ? (serial.startsWith('wifi:') ? serial : '') : (androidWireless.some((device) => device.serial === serial) ? serial : androidWireless[0]?.serial))
      const wirelessPlatform = dropTargetSession?.platform || platform
      const isOwner = ownerId === hostId
      const runtimeSlotRef = useRef(null)
      const runtimeEnabled = isOwner && sessions.length > 0
      useEffect(() => {
        if (!runtimeEnabled) return undefined
        const node = runtimeSlotRef.current
        if (!node) return undefined
        return workspace.attachRuntimeSlot(hostId, node)
      }, [workspace, hostId, runtimeEnabled])
      useEffect(() => {
        if (!fullscreenId) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault(); event.stopPropagation(); workspace.exitFullscreen()
        }
        const onChange = () => { if (!document.fullscreenElement) workspace.exitFullscreen() }
        window.addEventListener('keydown', onKey, true)
        document.addEventListener('fullscreenchange', onChange)
        return () => { window.removeEventListener('keydown', onKey, true); document.removeEventListener('fullscreenchange', onChange) }
      }, [fullscreenId, workspace])
      const focusDevice = useCallback((deviceId, arm = false) => { workspace.activateHost(hostId); return workspace.focusDevice(deviceId, arm) }, [hostId, workspace])
      const disconnectDevice = useCallback((deviceId) => workspace.disconnectDevice(deviceId), [workspace])
      const connectTarget = useCallback((target) => { workspace.activateHost(hostId); return workspace.connectTarget(target) }, [hostId, workspace])
      const exitFullscreen = useCallback(() => workspace.exitFullscreen(), [workspace])
      const ensureAudioContext = workspace.ensureAudioContext
      const setSerial = (next) => { preferredSerialByPlatform[platform] = next; workspace.setTarget(next) }
      const setQuality = (value) => workspace.setQuality(value)
      const setAudioOn = (next) => workspace.setAudioOn(next)
      const setPairAddress = (value) => workspace.update({ pairAddress: value })
      const setPairCode = (value) => workspace.update({ pairCode: value })
      const setPairConnect = (value) => workspace.update({ pairConnect: value })
      const setIosAddress = (value) => workspace.update({ iosAddress: value })
      const setIosAddressOpen = (value) => workspace.update({ iosAddressOpen: typeof value === 'function' ? value(state.iosAddressOpen) : value })
      const toWireless = () => { workspace.activateHost(hostId); return workspace.toWireless() }
      const dropWireless = () => {
        const current = workspace.getState()
        const aSession = current.sessions.find((item) => item.deviceId === current.activeId)
        const selected = current.sessions.find((item) => item.platform === current.platform && item.serial === current.serial)
        const target = [aSession, selected].find((item) => item && (item.state === 'running' || item.state === 'recovering') && String(item.serial || '').includes(':'))
        const aw = current.platform === 'android' ? (current.status?.devices ?? []).filter((device) => (device.platform ?? 'android') === 'android' && device.serial.includes(':')) : []
        const address = target?.serial || (current.platform === 'ios' ? (current.serial.startsWith('wifi:') ? current.serial : '') : (aw.some((device) => device.serial === current.serial) ? current.serial : aw[0]?.serial))
        return workspace.dropWireless(target?.platform || current.platform, address)
      }
      const closePairing = () => workspace.closePairing()
      const pairDevice = () => { workspace.activateHost(hostId); return workspace.pairDevice() }
      const connectPairAddress = () => { workspace.activateHost(hostId); return workspace.connectPairAddress() }
      const togglePairing = () => { workspace.activateHost(hostId); workspace.togglePairing() }
      const ownerLabel = ownerId === 'center' ? '「易控」中心' : ownerId ? '右侧栏「易控」' : '当前入口'
      const panelClass = 'dpm-panel' + (embedded ? ' dpm-panel--embedded' : '') + (isOwner ? '' : ' dpm-panel--mirror')
      const activeRuntime = activeId ? runtimes[activeId] ?? null : null
      const activePlatform = activeRuntime?.platform || activeSession?.platform || platform
      const activeRunning = Boolean(activeSession && activeSession.state === 'running' && activeRuntime?.running !== false)
      const activeAudio = activeRuntime?.audio ?? activeSession?.audio
      const activeRotation = activeRuntime?.rotation ?? activeSession?.rotation ?? 0

      const sendActive = (message) => { workspace.activateHost(hostId); return workspace.sendActive(message) }
      const rebuildActiveAudio = () => { workspace.activateHost(hostId); return workspace.rebuildActiveAudio() }

      const renderToolButton = ([label, message]) => {
        const displayLabel = activePlatform === 'ios' && message.kind === 'rotate'
          ? (Math.abs(activeRotation % 180) === 90 ? '切竖屏' : '切横屏')
          : label
        const iconName = iconForTool(label, message)
        return h('button', {
          key: label,
          type: 'button',
          className: 'dpm-btn',
          title: displayLabel,
          disabled: !activeRunning || (activePlatform === 'ios' && iosToolBusy && ['app-switcher', 'rotate'].includes(message.kind)),
          onClick: () => sendActive(message)
        }, [
          iconName ? h(ToolIcon, { key: 'icon', name: iconName, size: 12 }) : null,
          h('span', { key: 'text' }, displayLabel)
        ])
      }

      const platformDevices = (status?.devices ?? []).filter(
        (device) => (device.platform ?? 'android') === platform
      )
      const devices = platformDevices.filter((device) => device.state === 'device')
      const unauthorized = platformDevices.filter((device) => device.state === 'unauthorized')
      const adbReady = Boolean(status?.adb?.ok)
      const iosReady = Boolean(status?.ios?.ok)
      const providerReady = platform === 'ios' ? iosReady : adbReady
      const manualIosSerial = platform !== 'ios' ? undefined
        : serial
          ? (serial.startsWith('wifi:') ? serial : `wifi:${serial}`)
          : 'wifi:manual'
      const runningCount = sessions.filter((item) => item.state === 'running').length
      const recoveringCount = sessions.filter((item) => item.state === 'recovering').length
      const activeName = activeSession ? displayNameOf(activeSession) : ''
      const frameCaption = runningCount > 0
        ? `${activeName || '已连接'} · 当前操作 · 共 ${runningCount} 台在线${recoveringCount ? ` · ${recoveringCount} 台重连中` : ''}`
        : sessions.some((item) => item.state === 'connecting')
          ? '正在连接…'
          : autoConnecting ? '自动连接中…' : '未连接 · 可同时连接并操作多台设备'
      const statusDotClass = runningCount > 0
        ? 'dpm-status__dot dpm-status__dot--live'
        : (busy || autoConnecting || sessions.length > 0 ? 'dpm-status__dot dpm-status__dot--busy' : 'dpm-status__dot')
      const iosOffline = !selectedRunning && platform === 'ios' && devices.some((device) => device.serial === serial && device.online === false)
      const emptyBadgeTone = (!providerReady || unauthorized.length > 0)
        ? 'dpm-empty-device__badge dpm-empty-device__badge--warn'
        : (devices.length > 0 ? 'dpm-empty-device__badge dpm-empty-device__badge--ready' : 'dpm-empty-device__badge')
      const allToolGroups = toolGroupsFor(activePlatform)
      const navGroup = allToolGroups.find((group) => group.id === 'nav')
      const volumeGroup = allToolGroups.find((group) => group.id === 'volume')
      const systemGroup = allToolGroups.find((group) => group.id === 'system')
      const viewGroup = allToolGroups.find((group) => group.id === 'view')

      const switchPlatform = (next) => { workspace.activateHost(hostId); workspace.switchPlatform(next) }
      const connectSelected = () => {
        const current = workspace.getState()
        if (!current.serial) return
        workspace.activateHost(hostId)
        void workspace.connectTarget({ targetPlatform: current.platform, targetSerial: current.serial, maxSize: current.quality, syncSelection: true })
      }

      const hasSizedCards = sessions.some((item) =>
        item.state === 'running' && Boolean(windowSizes[item.deviceId]))

      // 入口不再直接渲染播放器。非活跃入口只画镜像提示，活跃入口的卡片由持久运行层迁入槽位。
      const cards = sessions.map((item) => {
        if (item.state === 'running') {
          const id = item.deviceId
          return h('div', {
            key: id + ':mirror', className: 'dpm-device-card dpm-remote-card', 'data-device-id': id, 'data-runtime-owner': ownerId || ''
          }, [
            h('div', { key: 'inner', className: 'dpm-remote-card__inner' }, [
              h('div', { key: 'title', className: 'dpm-remote-card__title' }, displayNameOf(item) + ' · 在线'),
              h('div', { key: 'desc', className: 'dpm-remote-card__desc' }, '实时画面与触摸正由' + ownerLabel + '承载；连接、选择与操作状态已同步。'),
              h('button', { key: 'takeover', type: 'button', className: 'dpm-btn dpm-btn--primary', onClick: () => workspace.activateHost(hostId) }, '接管画面')
            ])
          ])
        }
        return h(SessionPlaceholder, { key: item.deviceId + ':placeholder', session: item, onDisconnect: disconnectDevice, busy })
      })
      return h('div', {
        className: panelClass,
        'data-host': hostId,
        'data-owner': isOwner ? 'true' : 'false',
        'data-embedded': embedded ? 'true' : 'false',
        'data-session-count': sessions.length,
        'data-active-device': activeId || '',
        'data-runtime-owner': ownerId || '',
        onPointerDownCapture: () => workspace.activateHost(hostId),
        onFocusCapture: () => workspace.activateHost(hostId)
      }, [
        h('div', { key: 'header', className: 'dpm-header' }, [
          h('div', { key: 'bar', className: 'dpm-row' }, [
            h('div', { key: 'platform', className: 'dpm-seg', role: 'tablist', 'aria-label': '设备平台' }, [
              h('button', {
                key: 'android', type: 'button', role: 'tab', 'aria-selected': platform === 'android',
                className: platform === 'android' ? 'dpm-seg__btn dpm-seg__btn--active' : 'dpm-seg__btn',
                disabled: Boolean(busy),
                onClick: () => switchPlatform('android')
              }, '安卓'),
              h('button', {
                key: 'ios', type: 'button', role: 'tab', 'aria-selected': platform === 'ios',
                className: platform === 'ios' ? 'dpm-seg__btn dpm-seg__btn--active' : 'dpm-seg__btn',
                disabled: Boolean(busy),
                onClick: () => switchPlatform('ios')
              }, 'iOS')
            ]),
            h('select', {
              key: 'pick',
              className: 'dpm-field dpm-select',
              value: serial,
              onChange: (event) => {
                const next = event.target.value
                preferredSerialByPlatform[platform] = next
                setSerial(next)
              },
              disabled: Boolean(busy),
              style: { flex: '1 1 auto' }
            }, devices.length === 0
              ? [h('option', { key: 'none', value: '' }, providerReady
                  ? '未检测到设备'
                  : (platform === 'ios' ? '驱动未就绪' : 'adb 不可用'))]
              : devices.map((device, index) => {
                  const sameModel = devices.filter((item) => (item.model || '') === (device.model || '')).length > 1
                  const base = (device.model ? String(device.model).replace(/_/g, ' ') : '')
                    || (platform === 'ios' ? 'iPhone' : '安卓设备')
                  const suffix = sameModel ? ` #${index + 1}` : ''
                  const state = device.online === true ? ' · 在线' : device.online === false ? ' · 离线' : ''
                  const connected = sessions.some((item) => item.platform === platform && item.serial === device.serial && item.state !== 'recovering')
                  return h('option', { key: device.serial, value: device.serial }, `${base}${suffix}${state}${connected ? ' · 已连接' : ''}`)
                })),
            selectedRunning
              ? h('button', {
                  key: 'dis',
                  type: 'button',
                  className: 'dpm-btn dpm-btn--disconnect',
                  disabled: Boolean(busy),
                  onClick: () => disconnectDevice(selectedRunning.deviceId)
                }, '断开')
              : h('button', {
                  key: 'con',
                  type: 'button',
                  className: 'dpm-btn dpm-btn--primary',
                  onClick: connectSelected,
                  disabled: !serial || Boolean(busy) || Boolean(selectedRecovering),
                  title: selectedRecovering ? '这台设备正在自动重连；可在下方设备卡片单独断开' : ''
                }, busy || (selectedRecovering ? '自动连接中' : '连接'))
          ]),
          h('div', { key: 'frame', className: 'dpm-subbar' }, [
            h('div', { key: 'status', className: 'dpm-status' }, [
              h('span', { key: 'dot', className: statusDotClass }),
              h('span', {
                key: 'cap',
                className: runningCount > 0 ? 'dpm-caption dpm-caption--live' : 'dpm-caption',
                title: frameCaption
              }, frameCaption)
            ]),
            h('div', { key: 'ctrls', className: 'dpm-stream-ctrls' }, [
              h('select', {
                key: 'quality',
                className: 'dpm-field dpm-field--compact dpm-select',
                value: String(quality),
                style: { flex: 'none' },
                onChange: (event) => {
                  const value = Number(event.target.value)
                  setQuality(value)
                  if (activeRunning) void reconnectActive(value)
                },
                title: '画面长边像素，卡就往下调；原画=设备原生分辨率+高码率；只重连当前设备，不影响其他设备',
                'aria-label': '画面质量'
              }, [
                h('option', { key: '720', value: '720' }, '流畅'),
                h('option', { key: '1080', value: '1080' }, '标准'),
                h('option', { key: '1600', value: '1600' }, '高清'),
                h('option', { key: '0', value: '0' }, '原画')
              ]),
              h('button', {
                key: 'rebuild',
                type: 'button',
                className: 'dpm-btn dpm-btn--compact',
                disabled: !activeRunning,
                title: '画面花屏或卡住时请求当前设备的新关键帧',
                onClick: () => { workspace.activateHost(hostId); workspace.resetActivePicture() }
              }, [
                h(ToolIcon, { key: 'icon', name: 'rebuild', size: 12 }),
                h('span', { key: 'text' }, '重建画面')
              ]),
              h('button', {
                key: 'rebuild-audio',
                type: 'button',
                className: 'dpm-btn dpm-btn--compact',
                disabled: !activeRunning || activeAudio === false || audioRebuilding,
                title: '切换应用后无声时重新建立当前设备的音频流',
                onClick: rebuildActiveAudio
              }, [
                h(ToolIcon, { key: 'icon', name: 'rebuild', size: 12 }),
                h('span', { key: 'text' }, audioRebuilding ? '重建中…' : '重建音频')
              ]),
              h('button', {
                key: 'audio',
                type: 'button',
                className: activeRunning && audioOn && activeAudio !== false
                  ? 'dpm-btn dpm-btn--icon dpm-btn--compact dpm-btn--active'
                  : 'dpm-btn dpm-btn--icon dpm-btn--compact',
                onClick: () => {
                  const next = !audioOn
                  setAudioOn(next)
                  if (next) {
                    ensureAudioContext().then((context) => {
                      if (context?.state === 'suspended') context.resume().catch(() => {})
                    }).catch(() => {})
                  }
                },
                title: activeAudio === false
                  ? (activePlatform === 'ios'
                      ? '当前环境缺少 AAC-ELD 解码器，iPhone 声音无法转发'
                      : '该设备不支持音频转发')
                  : (audioOn ? '关闭声音（仅当前操作设备发声）' : '打开声音（仅当前操作设备发声）'),
                disabled: activeAudio === false,
                'aria-label': audioOn ? '关闭声音' : '打开声音',
                'aria-pressed': audioOn
              }, h(SpeakerIcon, { muted: !audioOn }))
            ])
          ])
        ]),
        !isOwner && sessions.length > 0 ? h('div', { key: 'mirror', className: 'dpm-banner dpm-mirror' }, [
          h('span', { key: 'text', className: 'dpm-mirror__text' }, '实时画面与触摸正由' + ownerLabel + '承载；连接、选择与操作状态已同步。'),
          h('button', { key: 'take', type: 'button', className: 'dpm-btn dpm-btn--compact dpm-btn--primary', onClick: () => workspace.activateHost(hostId) }, '接管画面')
        ]) : null,
        iosOffline
          ? h('div', { key: 'offline', className: 'dpm-banner dpm-note' },
              '无线地址暂时不可达。可以手填手机当前的 IP，或插线再点「转无线」。')
          : null,
        notice.length > 0 ? h('div', { key: 'notice', className: 'dpm-banner dpm-note' }, notice) : null,
        busy.length > 0 && runningCount > 0 ? h('div', { key: 'busy', className: 'dpm-banner dpm-note' }, busy) : null,
        error.length > 0 ? h('div', { key: 'err', className: 'dpm-banner dpm-error' }, error) : null,
        h('div', { key: 'workbench', className: 'dpm-workbench' }, [
        h('div', { key: 'quickbar', className: 'dpm-quickbar' }, [
          h('div', { key: 'toolbar', className: 'dpm-toolbar' }, [
            navGroup ? h('div', { key: 'nav', className: 'dpm-nav-bar', role: 'group', 'aria-label': '导航按键' },
              navGroup.items.map(renderToolButton)) : null,
            h('div', { key: 'tools', className: `dpm-tools dpm-tools--${activePlatform}` }, [
              h('div', { key: 'media', className: 'dpm-tools__row dpm-tools__row--media' }, [
                volumeGroup ? h('div', {
                  key: 'volume',
                  className: 'dpm-tools__group dpm-tools__group--volume',
                  role: 'group',
                  'aria-label': '音量'
                }, volumeGroup.items.map(renderToolButton)) : null,
                viewGroup ? h('div', {
                  key: 'view',
                  className: 'dpm-tools__group dpm-tools__group--view',
                  role: 'group',
                  'aria-label': '画面'
                }, viewGroup.items.map(renderToolButton)) : null
              ]),
              systemGroup ? h('div', {
                key: 'system',
                className: 'dpm-tools__row dpm-tools__group dpm-tools__group--system',
                role: 'group',
                'aria-label': '系统按键'
              }, systemGroup.items.map(renderToolButton)) : null
            ]),
            h('div', { key: 'wire', className: 'dpm-wire', role: 'group', 'aria-label': '连接管理' }, [
              h('button', {
                key: 'tcpip',
                type: 'button',
                className: 'dpm-btn',
                disabled: (!activeRunning && !serial) || String(activeSession?.serial || serial).includes(':') || Boolean(busy),
                title: '把当前设备的 USB 调试切到无线并自动连上（只影响这台设备）',
                onClick: toWireless
              }, [
                h(ToolIcon, { key: 'icon', name: 'wifi', size: 12 }),
                h('span', { key: 'text' }, '转无线')
              ]),
              platform === 'android' ? h('button', {
                key: 'pair',
                type: 'button',
                className: pairing ? 'dpm-btn dpm-btn--active' : 'dpm-btn',
                disabled: Boolean(busy),
                'aria-expanded': pairing,
                onClick: togglePairing
              }, [
                h(ToolIcon, { key: 'icon', name: 'pair', size: 12 }),
                h('span', { key: 'text' }, '配对')
              ]) : h('button', {
                key: 'ios-address',
                type: 'button',
                className: iosAddressOpen ? 'dpm-btn dpm-btn--active' : 'dpm-btn',
                disabled: Boolean(busy),
                'aria-expanded': iosAddressOpen,
                onClick: () => setIosAddressOpen((open) => !open)
              }, [
                h(ToolIcon, { key: 'icon', name: 'pair', size: 12 }),
                h('span', { key: 'text' }, '手填地址')
              ]),
              h('button', {
                key: 'drop',
                type: 'button',
                className: 'dpm-btn',
                disabled: Boolean(busy) || !wirelessAddress,
                title: wirelessPlatform === 'ios' ? '停止这台 iPhone 的无线投屏或取消重连，保留配对' : '断开电脑与这台无线设备之间的通道，不影响其他设备',
                onClick: dropWireless
              }, [
                h(ToolIcon, { key: 'icon', name: 'unlink', size: 12 }),
                h('span', { key: 'text' }, '断开连接')
              ])
            ]),
          ]),
          iosAddressOpen && platform === 'ios' ? h('form', {
            key: 'ios-address-form',
            className: 'dpm-pair',
            onSubmit: (event) => {
              event.preventDefault()
              if (manualIosSerial && iosAddress.trim() && !busy) {
                void connectTarget({
                  targetPlatform: 'ios',
                  targetSerial: manualIosSerial,
                  maxSize: quality,
                  manualAddress: iosAddress.trim(),
                  syncSelection: true
                })
              }
            }
          }, [
            h('div', { key: 'address', className: 'dpm-row' }, [
              h('input', {
                key: 'ip',
                className: 'dpm-field',
                'aria-label': 'iPhone 无线 IP 地址',
                placeholder: 'iPhone 当前的 IP 地址',
                value: iosAddress,
                maxLength: 15,
                disabled: Boolean(busy),
                onChange: (event) => setIosAddress(event.target.value),
                style: { flex: '1 1 auto' }
              }),
              h('button', {
                key: 'connect',
                type: 'submit',
                className: 'dpm-btn dpm-btn--primary',
                disabled: !iosAddress.trim() || Boolean(busy)
              }, '连接')
            ])
          ]) : null,
          pairing && platform === 'android' ? h('div', { key: 'pair', className: 'dpm-pair' }, [
            h('input', {
              key: 'addr',
              className: 'dpm-field',
              value: pairAddress,
              placeholder: '配对地址：192.168.1.5:37123',
              onChange: (event) => setPairAddress(event.target.value)
            }),
            h('div', { key: 'code', className: 'dpm-row' }, [
              h('input', {
                key: 'digits',
                className: 'dpm-field',
                value: pairCode,
                inputMode: 'numeric',
                maxLength: 6,
                placeholder: '6 位配对码',
                onChange: (event) => setPairCode(event.target.value.replace(/\D/g, '').slice(0, 6)),
                style: { flex: '1 1 auto' }
              }),
              h('button', {
                key: 'go', type: 'button', className: 'dpm-btn dpm-btn--primary',
                disabled: Boolean(busy) || !pairAddress.trim() || pairCode.length !== 6,
                onClick: pairDevice
              }, '配对'),
              h('button', {
                key: 'cancel', type: 'button', className: 'dpm-btn', disabled: Boolean(busy),
                onClick: closePairing
              }, '取消')
            ]),
            pairNote.length > 0 ? h('div', { key: 'note', className: 'dpm-banner dpm-note' }, pairNote) : null,
            pairNote.length > 0 ? h('div', { key: 'link', className: 'dpm-row' }, [
              h('input', {
                key: 'link-addr',
                className: 'dpm-field',
                value: pairConnect,
                placeholder: '连接地址：192.168.1.5:41234',
                onChange: (event) => setPairConnect(event.target.value),
                style: { flex: '1 1 auto' }
              }),
              h('button', {
                key: 'link-go', type: 'button', className: 'dpm-btn',
                disabled: Boolean(busy) || !pairConnect.trim(),
                onClick: connectPairAddress
              }, '连接')
            ]) : null
          ]) : null
        ]),
        h('div', { key: 'stage-area', className: 'dpm-stage-area' }, [
        sessions.length > 0 ? h('div', {
          key: 'switcher',
          className: 'dpm-switcher',
          role: 'group',
          'aria-label': '切换当前操作设备'
        }, [
          h('span', { key: 'label', className: 'dpm-switcher__label' }, '当前操作'),
          ...sessions.map((item) => {
            const active = activeId === item.deviceId
            const clickable = item.state === 'running'
            return h('button', {
              key: item.deviceId,
              type: 'button',
              className: active ? 'dpm-switcher__chip dpm-switcher__chip--active' : 'dpm-switcher__chip',
              'data-device-id': item.deviceId,
              'data-active': active ? 'true' : 'false',
              'aria-pressed': active,
              disabled: !clickable,
              title: `${displayNameOf(item)} · ${statusText(item.state)}${clickable ? ' · 点击切换当前画面，不会断开任何设备' : ''}`,
              onClick: () => { if (clickable) focusDevice(item.deviceId, true) }
            }, [
              h('span', { key: 'dot', className: item.state === 'running' ? 'dpm-switcher__dot' : 'dpm-switcher__dot dpm-switcher__dot--idle' }),
              h('span', { key: 'name' }, `${displayNameOf(item)}${active ? ' · 当前' : ''}`)
            ])
          })
        ]) : null,
        sessions.length > 0
          ? (isOwner
              ? h('div', { key: 'runtime-anchor', ref: runtimeSlotRef, className: 'dpm-runtime-anchor', 'data-runtime-host': hostId })
              : h('div', {
                  key: 'grid',
                  className: sessions.length === 1
                    ? 'dpm-grid dpm-grid--single'
                    : `dpm-grid dpm-grid--multi${hasSizedCards ? ' dpm-grid--multi--resizable' : ''}`
                }, cards))
          : h('div', { key: 'empty-stage', className: 'dpm-stage dpm-stage--empty' }, [
              h('div', { key: 'hint', className: 'dpm-hint' }, h('div', { className: 'dpm-empty-device' }, [
                h('div', { key: 'badge', className: emptyBadgeTone }, h(ToolIcon, { name: 'phone', size: 18 })),
                h('div', { key: 'text', className: 'dpm-empty-device__text' }, autoConnecting
                  ? '系统正在自动连接…'
                  : platform === 'ios'
                    ? (status?.ios?.preparing
                        ? (status.ios.preparingMessage || '首次连接，正在下载 iOS 运行时…')
                        : iosReady
                          ? (unauthorized.length > 0
                              ? '请在 iPhone 上点「信任此电脑」并输入锁屏密码'
                              : devices.length > 0
                                ? (serial.startsWith('wifi:') ? 'iPhone 已配对，点右上「连接」尝试无线投屏' : '已发现 iPhone，点右上「连接」开始投屏')
                                : '插上 iPhone 并解锁，首次连接点击「信任此电脑」')
                          : (status?.ios?.error || '未检测到 Apple 驱动服务，请先安装 Apple Devices 或 iTunes'))
                    : adbReady
                      ? (unauthorized.length > 0
                          ? '手机上弹出过「允许 USB 调试吗？」，点允许后重试'
                          : devices.length > 0
                            ? '已发现设备，点右上「连接」开始投屏；连接另一台不会中断当前投屏'
                            : '插上手机，打开开发者选项里的「USB 调试」，然后点连接')
                      : (status?.adb?.preparing
                          ? '正在检查插件内置 ADB…'
                          : `插件内置 ADB 不可用：${status?.adb?.error ?? '未知错误'}。请重新安装完整的 easy-control-phone 插件包。`))
              ]))
            ]),
          ]),
      ]),
        showHistory ? h(PhoneHistoryPanel, { key: 'history', visible: Boolean(visible) }) : null
      ])
    }

    /** 侧栏适配器：保持原页签组件身份与显示，状态和实时运行时由共享工作区单例承载。 */
    function PhonePanel({ useTabInfo, workspace }) {
      const { tab } = useTabInfo()
      const tabId = tab.id
      const visible = Boolean(tab.visible)
      const hostId = 'sidebar:' + tabId
      useEffect(() => workspace.registerHost({ id: hostId, kind: 'sidebar', tabId }), [hostId, tabId, workspace])
      useEffect(() => { workspace.setHostVisible(hostId, visible) }, [hostId, visible, workspace])
      return h(PhoneWorkspaceView, { workspace, hostId, visible, showHistory: true, embedded: false })
    }

    /**
     * 底部操作历史页：时间、操作设备、操作动作，支持按设备/操作类型筛选与文本搜索。
     * 顶部拖拽手柄调列表高度（上下键/Home/End，双击折叠/展开）；标题栏可折叠到底部；
     * 清除需内联二次确认，由父级控制器串行化 DELETE 与轮询，成功后计数归零并保留筛选条件。
     */
    const historyDayKey = (value) => { const d = new Date(value); return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` : '' }
    const historyDayLabel = (value) => {
      const d = new Date(value)
      if (!Number.isFinite(d.getTime())) return ''
      const today = new Date()
      const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
      const diff = Math.round((dayStart(today) - dayStart(d)) / 86400000)
      if (diff === 0) return '今天'
      if (diff === 1) return '昨天'
      return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
    }

    function PhoneHistory({ records, total = 0, loading = false, loadingMore = false, error = '', enabled = true, clearing = false, onRefresh, onLoadMore, onClear, boundsRef = null }) {
      const [filter, setFilter] = useState({ device: 'all', action: 'all', source: 'all', category: 'all', result: 'all', query: '' })
      const onFilter = useCallback((next) => setFilter((prev) => ({ ...prev, ...next })), [])
      const safeRecords = Array.isArray(records) ? records : []
      const list = filterHistory(safeRecords, filter)
      const filtersActive = filter.device !== 'all' || filter.action !== 'all' || filter.source !== 'all' || filter.category !== 'all' || filter.result !== 'all' || Boolean(filter.query)
      const resetFilters = useCallback(() => setFilter({ device: 'all', action: 'all', source: 'all', category: 'all', result: 'all', query: '' }), [])
      const devices = Array.from(new Map(safeRecords.map((record) => [record.device?.deviceId || '', record.device || null]).filter(([id]) => id)).values())
      const actions = Array.from(new Set(safeRecords.map((record) => record.action).filter(Boolean)))
      const historyPanel = useHistoryPanelPreference()
      const [historyDragging, setHistoryDragging] = useState(false)
      const [clearConfirming, setClearConfirming] = useState(false)
      const [historyMaxHeight, setHistoryMaxHeight] = useState(HISTORY_HEIGHT_MAX)
      const sectionRef = useRef(null)
      const stopHistoryDragRef = useRef(null)
      const maxHeightRef = useRef(historyMaxHeight)
      maxHeightRef.current = historyMaxHeight
      const collapsed = historyPanel.collapsed
      const effectiveHeight = clampHistoryHeight(historyPanel.height == null ? Math.round(historyMaxHeight * historyPanel.ratio) : historyPanel.height, historyMaxHeight)
      const heightRef = useRef(effectiveHeight)
      heightRef.current = effectiveHeight

      const applyHistoryPanel = useCallback((patch, persist = true) => updateHistoryPanelPreference(patch, { persist }), [])

      // 切换始终基于最新共享快照，避免旧实例的折叠值覆盖另一入口刚保存的状态。
      const toggleCollapsed = useCallback((force) => {
        applyHistoryPanel((base) => ({ collapsed: typeof force === 'boolean' ? force : !base.collapsed }))
      }, [applyHistoryPanel])

      // 按面板可视高度重算列表可用上限；只限制实际显示，不覆盖用户持久化的偏好高度。
      useEffect(() => {
        const measure = () => {
          let panelHeight = 0
          try {
            const scoped = boundsRef?.current
            const panel = scoped?.parentElement ?? sectionRef.current?.parentElement ?? sectionRef.current?.closest?.('.dpm-panel') ?? null
            panelHeight = Number(panel?.clientHeight) || 0
          } catch {}
          const next = historyHeightBounds(panelHeight).max
          setHistoryMaxHeight((prev) => (prev === next ? prev : next))
        }
        measure()
        let observer = null
        try { window.addEventListener?.('resize', measure) } catch {}
        try {
          const panel = boundsRef?.current ?? sectionRef.current?.closest?.('.dpm-panel') ?? null
          if (panel && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(measure)
            observer.observe(panel)
          }
        } catch {}
        return () => {
          try { window.removeEventListener?.('resize', measure) } catch {}
          try { observer?.disconnect?.() } catch {}
        }
      }, [boundsRef])

      useEffect(() => {
        if (safeRecords.length === 0) setClearConfirming(false)
      }, [safeRecords.length])

      useEffect(() => () => {
        try { stopHistoryDragRef.current?.() } catch {}
      }, [])
      // 任一入口或其他窗口折叠时，退出瞬时确认/拖拽，不把预览遗留到共享状态。
      useEffect(() => {
        if (!historyPanel.collapsed) return
        setClearConfirming(false)
        try { stopHistoryDragRef.current?.() } catch {}
      }, [historyPanel.collapsed])

      const handleGripKeyDown = (event) => {
        const key = event.key
        if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'PageUp' || key === 'PageDown' || key === 'Home' || key === 'End') {
          try { event.preventDefault() } catch {}
          const nextHeight = stepHistoryHeight(heightRef.current, key, maxHeightRef.current)
        applyHistoryPanel({ height: null, ratio: nextHeight / Math.max(1, maxHeightRef.current) })
        } else if (key === 'Enter' || key === ' ') {
          try { event.preventDefault() } catch {}
          toggleCollapsed()
        } else if (key === 'Escape') {
          setClearConfirming(false)
        }
      }

      const handleGripPointerDown = (event) => {
        if (event.button !== undefined && event.button !== 0 && event.pointerType !== 'touch') return
        const target = event.currentTarget
        const pointerId = event.pointerId
        const startY = Number(event.clientY) || 0
        const startHeight = heightRef.current
        const startPanel = getHistoryPanelPreference()
        const previousUserSelect = typeof document !== 'undefined' && document.body?.style ? document.body.style.userSelect : ''
        try { event.preventDefault?.() } catch {}
        try { target?.setPointerCapture?.(pointerId) } catch {}
        try { if (typeof document !== 'undefined' && document.body?.style) document.body.style.userSelect = 'none' } catch {}
        stopHistoryDragRef.current?.()
        setHistoryDragging(true)
        let active = true
        const samePointer = (pointerEvent) => pointerId === undefined || pointerEvent?.pointerId === undefined || pointerEvent.pointerId === pointerId
        const preview = (next) => applyHistoryPanel({ height: null, ratio: next / Math.max(1, maxHeightRef.current) }, false)
        let cleanup = () => {}
        const move = (moveEvent) => {
          if (!active || !samePointer(moveEvent)) return
          try { moveEvent.preventDefault?.() } catch {}
          if (getHistoryPanelPreference().collapsed) return
          const next = resizeHistoryHeight(startHeight, startY, moveEvent.clientY, maxHeightRef.current)
          heightRef.current = next
          preview(next)
        }
        const finish = (upEvent) => {
          if (!active || (upEvent && !samePointer(upEvent))) return
          const endY = Number(upEvent?.clientY)
          const next = Number.isFinite(endY)
            ? resizeHistoryHeight(startHeight, startY, endY, maxHeightRef.current)
            : heightRef.current
          active = false
          cleanup()
          heightRef.current = next
          // 提交高度与比例但保留最新共享的折叠值；别的入口刚折叠时，结束拖拽不应将其重新展开。
          applyHistoryPanel({ height: null, ratio: next / Math.max(1, maxHeightRef.current) })
        }
        const cancel = () => {
          if (!active) return
          active = false
          cleanup()
          heightRef.current = startHeight
          // 取消只撤销瞬时预览，保留原始高度/比例；不写存储，也不覆盖其他入口的折叠选择。
          applyHistoryPanel({ height: startPanel.height, ratio: startPanel.ratio }, false)
        }
        const onLost = () => cancel()
        try { target?.addEventListener?.('lostpointercapture', onLost, { once: true }) } catch {}
        cleanup = () => {
          try { window.removeEventListener?.('pointermove', move) } catch {}
          try { window.removeEventListener?.('pointerup', finish) } catch {}
          try { window.removeEventListener?.('pointercancel', cancel) } catch {}
          try { target?.removeEventListener?.('lostpointercapture', onLost) } catch {}
          try { target?.releasePointerCapture?.(pointerId) } catch {}
          try { if (typeof document !== 'undefined' && document.body?.style) document.body.style.userSelect = previousUserSelect } catch {}
          setHistoryDragging(false)
          if (stopHistoryDragRef.current === cancel) stopHistoryDragRef.current = null
        }
        stopHistoryDragRef.current = cancel
        try { window.addEventListener?.('pointermove', move, { passive: false }) } catch {}
        try { window.addEventListener?.('pointerup', finish) } catch {}
        try { window.addEventListener?.('pointercancel', cancel) } catch {}
      }

      const confirmClear = async () => {
        if (clearing) return
        try {
          await onClear?.()
        } catch {
          // 失败由父级状态中的错误提示呈现，确认条退出以免阻塞重试。
        } finally {
          setClearConfirming(false)
        }
      }

      const totalCount = Math.max(Number(total) || 0, safeRecords.length)
      const remaining = Math.max(0, totalCount - safeRecords.length)
      const titleText = `操作历史（${list.length}${safeRecords.length && safeRecords.length !== list.length ? `/${safeRecords.length}` : ''}）`
      const toggleLabel = collapsed ? '展开操作历史' : '折叠操作历史'
      return h('section', {
        ref: sectionRef,
        className: collapsed
          ? 'dpm-history dpm-history--collapsed'
          : (historyDragging ? 'dpm-history dpm-history--dragging' : 'dpm-history'),
        'data-testid': 'phone-history',
        'data-collapsed': collapsed ? 'true' : 'false',
        'aria-label': '操作历史'
      }, [
        !collapsed ? h('div', {
          key: 'grip',
          className: 'dpm-history__grip',
          role: 'separator',
          tabIndex: 0,
          'aria-orientation': 'horizontal',
          'aria-label': '调整操作历史高度',
          'aria-valuemin': HISTORY_HEIGHT_MIN,
          'aria-valuemax': historyMaxHeight,
          'aria-valuenow': effectiveHeight,
          'aria-valuetext': `${effectiveHeight} 像素`,
          title: '拖动调整操作历史高度；上下方向键调整；双击折叠/展开',
          onPointerDown: handleGripPointerDown,
          onKeyDown: handleGripKeyDown,
          onDoubleClick: () => toggleCollapsed()
        }) : null,
        h('div', { key: 'head', className: 'dpm-history__head' }, [
          h('button', {
            key: 'toggle',
            type: 'button',
            className: 'dpm-btn dpm-btn--icon dpm-history__toggle',
            'data-testid': 'history-toggle',
            'aria-expanded': !collapsed,
            'aria-label': toggleLabel,
            title: toggleLabel,
            onClick: () => toggleCollapsed()
          }, h(ToolIcon, { name: collapsed ? 'chevron-up' : 'chevron-down', size: 12 })),
          h('span', {
            key: 'title',
            className: 'dpm-history__title',
            title: collapsed ? '双击展开操作历史' : '双击折叠操作历史',
            onDoubleClick: () => toggleCollapsed()
          }, titleText),
          !collapsed ? h('div', { key: 'actions', className: 'dpm-history__actions' }, [
            h('button', {
              key: 'refresh',
              type: 'button',
              className: 'dpm-btn dpm-btn--compact',
              'aria-label': '刷新操作历史',
              title: '刷新操作历史',
              onClick: onRefresh,
              disabled: loading || clearing
            }, loading ? '刷新中…' : '刷新'),
            h('button', {
              key: 'clear',
              type: 'button',
              className: clearConfirming
                ? 'dpm-btn dpm-btn--compact dpm-history__clear dpm-history__clear--active'
                : 'dpm-btn dpm-btn--compact dpm-history__clear',
              'data-testid': 'history-clear',
              'aria-label': clearing ? '正在清除操作历史' : '清除操作历史',
              'aria-expanded': clearConfirming,
              title: '清除全部操作历史（需要二次确认）',
              disabled: clearing || safeRecords.length === 0,
              onClick: () => setClearConfirming((prev) => !prev)
            }, clearing ? '清除中…' : '清除')
          ]) : null
        ]),
        !collapsed && clearConfirming ? h('div', {
          key: 'confirm',
          className: 'dpm-history__confirm',
          role: 'group',
          'aria-label': '确认清除操作历史',
          'data-testid': 'history-clear-confirm-row'
        }, [
          h('span', { key: 'text', className: 'dpm-history__confirm-text' }, `确认清除全部 ${safeRecords.length} 条操作历史？此操作不可撤销`),
          h('button', {
            key: 'cancel',
            type: 'button',
            className: 'dpm-btn dpm-btn--compact dpm-history__confirm-btn',
            'data-testid': 'history-clear-cancel',
            'aria-label': '取消清除操作历史',
            disabled: clearing,
            onClick: () => setClearConfirming(false)
          }, '取消'),
          h('button', {
            key: 'confirm-go',
            type: 'button',
            className: 'dpm-btn dpm-btn--compact dpm-btn--danger dpm-history__confirm-btn',
            'data-testid': 'history-clear-confirm',
            'aria-label': '确认清除操作历史',
            disabled: clearing || safeRecords.length === 0,
            onClick: confirmClear
          }, clearing ? '清除中…' : '确认清除')
        ]) : null,
        !collapsed ? h('div', { key: 'filters', className: 'dpm-history__filters' }, [
          h('select', {
            key: 'device', className: 'dpm-field dpm-field--compact dpm-select', 'aria-label': '按手机筛选', value: filter.device,
            onChange: (event) => onFilter({ device: event.target.value })
          }, [
            h('option', { key: 'all', value: 'all' }, '全部手机'),
            ...devices.map((device) => h('option', { key: device.deviceId, value: device.deviceId }, device.displayName || device.model || device.serial || device.deviceId))
          ]),
          h('select', {
            key: 'action', className: 'dpm-field dpm-field--compact dpm-select', 'aria-label': '按操作类型筛选', value: filter.action,
            onChange: (event) => onFilter({ action: event.target.value })
          }, [
            h('option', { key: 'all', value: 'all' }, '全部操作'),
            ...actions.map((action) => h('option', { key: action, value: action }, actionLabelOf(action)))
          ]),
          h('select', {
            key: 'source', className: 'dpm-field dpm-field--compact dpm-select', 'aria-label': '按来源筛选', value: filter.source || 'all',
            onChange: (event) => onFilter({ source: event.target.value })
          }, [
            h('option', { key: 'all', value: 'all' }, '全部来源'),
            h('option', { key: 'plugin', value: 'plugin' }, '插件'),
            h('option', { key: 'adb', value: 'adb' }, 'ADB'),
            h('option', { key: 'manual', value: 'manual' }, '投屏手动')
          ]),
          h('select', {
            key: 'category', className: 'dpm-field dpm-field--compact dpm-select', 'aria-label': '按操作类别筛选', value: filter.category || 'all',
            onChange: (event) => onFilter({ category: event.target.value })
          }, [
            h('option', { key: 'all', value: 'all' }, '全部类别'),
            h('option', { key: 'operation', value: 'operation' }, '设备操作'),
            h('option', { key: 'readonly', value: 'readonly' }, '只读'),
            h('option', { key: 'connection', value: 'connection' }, '连接管理')
          ]),
          h('select', {
            key: 'result', className: 'dpm-field dpm-field--compact dpm-select', 'aria-label': '按操作结果筛选', value: filter.result || 'all',
            onChange: (event) => onFilter({ result: event.target.value })
          }, [
            h('option', { key: 'all', value: 'all' }, '全部结果'),
            h('option', { key: 'failed', value: 'failed' }, '仅失败')
          ]),
          h('input', {
            key: 'query', className: 'dpm-field dpm-field--compact dpm-history__search', type: 'search', placeholder: '搜索动作、设备、命令或错误码…', 'aria-label': '搜索操作历史',
            value: filter.query, onChange: (event) => onFilter({ query: event.target.value })
          }),
          filtersActive ? h('button', { key: 'reset-filters', type: 'button', className: 'dpm-btn dpm-btn--compact dpm-history__reset', 'aria-label': '清除筛选条件', onClick: resetFilters }, '清除筛选') : null
        ]) : null,
        !collapsed && error ? h('div', { key: 'error', className: 'dpm-banner dpm-warn' }, error) : null,
        !collapsed && loadingMore ? h('div', { key: 'more-status', className: 'dpm-history__status', role: 'status' }, '正在加载更多操作记录…') : null,
        !collapsed && !enabled ? h('div', { key: 'off', className: 'dpm-history__empty' }, '历史记录已在设置中关闭') : null,
        !collapsed && enabled && !error && list.length === 0 ? h('div', { key: 'empty', className: loading ? 'dpm-history__empty dpm-history__empty--loading' : 'dpm-history__empty', role: 'status' }, [
          h('span', { key: 'icon', className: 'dpm-history__empty-icon', 'aria-hidden': true }, loading ? h(CenterGlyph, { name: 'refresh', size: 18, className: 'ecp-center__spin' }) : h(CenterGlyph, { name: 'clock', size: 18 })),
          h('span', { key: 'text', className: 'dpm-history__empty-text' }, loading ? '正在读取操作历史…' : filtersActive ? '暂无匹配的操作历史' : '还没有操作记录'),
          h('span', { key: 'hint', className: 'dpm-history__empty-hint' }, loading ? '正在同步最新记录，请稍候。' : filtersActive ? '调整或清除筛选条件后再查看。' : '连接设备并操作后，记录会按时间显示在这里。')
        ]) : null,
        !collapsed && list.length > 0 ? h('ul', { key: 'list', className: 'dpm-history__list', 'aria-label': `操作记录，共 ${list.length} 条`, style: { height: `${effectiveHeight}px` } }, (() => {
          let previousDay = ''
          return list.map((record) => {
            const dayKey = historyDayKey(record.time)
            const showDay = Boolean(dayKey) && dayKey !== previousDay
            previousDay = dayKey || previousDay
            return h('li', {
              key: record.id || `${record.time}:${record.action}`,
              className: 'dpm-history__row',
              'data-action': record.action,
              'data-device-id': record.device?.deviceId || '',
              title: historySummaryOf(record)
            }, [
              showDay ? h('span', { key: 'day', className: 'dpm-history__day', 'aria-hidden': true }, historyDayLabel(record.time)) : null,
              h('span', { key: 'time', className: 'dpm-history__time' }, formatHistoryTime(record.time)),
              h('span', { key: 'action', className: 'dpm-history__action' }, [
                record.source ? h('span', { key: 'source', className: `dpm-history__badge dpm-history__badge--${record.source || 'plugin'}` }, sourceLabelOf(record.source)) : null,
                record.category && record.category !== 'operation' ? h('span', { key: 'category', className: `dpm-history__badge dpm-history__badge--${record.category}` }, categoryLabelOf(record.category)) : null,
                h('span', { key: 'label', className: 'dpm-history__label' }, actionLabelOf(record.action)),
                record.pending || typeof record.ok === 'boolean' ? h('span', { key: 'result', className: 'dpm-history__result', 'data-result': record.pending ? 'pending' : record.ok ? 'ok' : 'failed' }, record.pending ? '进行中' : record.ok ? '成功' : '失败') : null
              ]),
              record.summary ? h('span', { key: 'summary', className: 'dpm-history__summary' }, record.summary) : null,
              h('span', { key: 'device', className: 'dpm-history__device' }, record.device?.displayName || record.device?.model || record.device?.serial || '—')
            ])
          })
        })()) : null,
        !collapsed && (safeRecords.length > 0 || loadingMore) ? h('div', { key: 'foot', className: 'dpm-history__foot' }, [
          h('span', { key: 'count', className: 'dpm-history__count' }, loadingMore ? '正在加载更多…' : filtersActive ? `已匹配 ${list.length} / ${safeRecords.length} 条` : `已显示 ${safeRecords.length} / ${totalCount} 条`),
          remaining > 0 && typeof onLoadMore === 'function' ? h('button', {
            key: 'more', type: 'button', className: 'dpm-btn dpm-btn--compact dpm-history__more',
            disabled: loadingMore || loading || clearing, onClick: () => { void onLoadMore() }
          }, loadingMore ? '加载中…' : `加载更多（剩余 ${remaining} 条）`) : null
        ]) : null
      ])
    }

    /** 易控统一标记：机框内的双滑杆。入口、中心 Logo 与插件包图标共用此几何。 */
    function BrandMark({ size = 24, className }) {
      const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false', className: className ? 'dpm-brand-mark ' + className : 'dpm-brand-mark' }
      return h('svg', common, [
        h('rect', { key: 'frame', x: 4, y: 2.5, width: 16, height: 19, rx: 4.2 }),
        h('path', { key: 'rail-a', d: 'M8 9h8' }),
        h('path', { key: 'rail-b', d: 'M8 15h8' }),
        h('circle', { key: 'knob-a', cx: 14.6, cy: 9, r: 1.65, fill: 'currentColor', strokeWidth: 1 }),
        h('circle', { key: 'knob-b', cx: 9.8, cy: 15, r: 1.65, fill: 'currentColor', strokeWidth: 1 })
      ])
    }

    function CenterEntryIcon({ size }) {
      return h(BrandMark, { size: typeof size === 'number' && size > 0 ? size : 18 })
    }

    /** 线性图标集合（仅中心页与入口图标使用，全部 aria-hidden）。 */
    function CenterGlyph({ name, size = 18, className }) {
      const common = {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false', className
      }
      if (name === 'refresh') {
        return h('svg', common, [
          h('path', { key: 'a', d: 'M20 11a8 8 0 0 0-14.5-4.9L4 8' }),
          h('path', { key: 'b', d: 'M4 4v4h4' }),
          h('path', { key: 'c', d: 'M4 13a8 8 0 0 0 14.5 4.9L20 16' }),
          h('path', { key: 'd', d: 'M20 20v-4h-4' })
        ])
      }
      if (name === 'arrow-up-right') {
        return h('svg', common, [
          h('path', { key: 'a', d: 'M7 17 17 7' }),
          h('path', { key: 'b', d: 'M8 7h9v9' })
        ])
      }
      if (name === 'alert') {
        return h('svg', common, [
          h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }),
          h('path', { key: 'b', d: 'M12 7.6v5.2' }),
          h('circle', { key: 'c', cx: 12, cy: 16.3, r: 0.6, fill: 'currentColor', stroke: 'none' })
        ])
      }
      if (name === 'clock') {
        return h('svg', common, [
          h('circle', { key: 'a', cx: 12, cy: 12, r: 9 }),
          h('path', { key: 'b', d: 'M12 7.5V12l3 1.8' })
        ])
      }
      return h('svg', common, [
        h('rect', { key: 'frame', x: 6.5, y: 2.5, width: 11, height: 19, rx: 2.8 }),
        h('path', { key: 'line', d: 'M10.2 18.2h3.6' })
      ])
    }

    /** 设备会话匹配：以宿主会话 deviceId 为准，兼容 platform + serial。 */
    const centerSessionFor = (device, sessions) => {
      const key = deviceKeyOf(device || {})
      const platform = device?.platform ?? 'android'
      return (Array.isArray(sessions) ? sessions : []).find((session) => session && (
        (session.deviceId && session.deviceId === key) ||
        ((session.platform ?? 'android') === platform && session.serial && session.serial === device?.serial)
      )) || null
    }

    /** 把设备在线态与投屏会话态归一为页面使用的状态标签与色调节点，纯函数便于测试。 */
    const centerDeviceStatusOf = (device, session) => {
      const sessionState = String(session?.state || '')
      if (sessionState === 'running') return { tone: 'brand', label: '投屏中', sessionState, online: true }
      if (sessionState === 'connecting') return { tone: 'brand', label: '正在连接', sessionState, online: true }
      if (sessionState === 'recovering') return { tone: 'warn', label: '重连中', sessionState, online: true }
      if (sessionState === 'error') return { tone: 'danger', label: '连接异常', sessionState, online: true }
      const raw = String(device?.state || '').trim()
      if (raw === 'device' || raw === 'connected') return { tone: 'ok', label: raw === 'connected' ? '已连接' : '在线', sessionState: '', online: true }
      const labels = { unauthorized: '等待授权', authorizing: '正在授权', offline: '离线', unpaired: '未配对', pairing: '配对中', disconnected: '已断开' }
      if (labels[raw]) return { tone: raw === 'offline' || raw === 'disconnected' ? 'muted' : 'warn', label: labels[raw], sessionState: '', online: false }
      if (!raw) return { tone: 'muted', label: '状态未知', sessionState: '', online: false }
      return { tone: 'warn', label: raw, sessionState: '', online: false }
    }

    const centerDeviceRowsOf = (data) => {
      const devices = Array.isArray(data?.devices) ? data.devices : []
      const sessions = Array.isArray(data?.sessions) ? data.sessions : []
      return devices.map((device, index) => {
        const session = centerSessionFor(device, sessions)
        const info = centerDeviceStatusOf(device, session)
        const platform = device?.platform === 'ios' ? 'ios' : 'android'
        const source = session && info.sessionState ? session : device
        const name = displayNameOf(source || device)
        return {
          key: (deviceKeyOf(source || device) || 'device') + ':' + index,
          name,
          platform,
          platformLabel: platform === 'ios' ? 'iPhone' : 'Android',
          serial: String(device?.serial || device?.deviceId || ''),
          ...info
        }
      })
    }

    const centerSummaryOf = (data) => {
      const rows = centerDeviceRowsOf(data)
      const online = rows.filter((row) => row.online).length
      const streaming = rows.filter((row) => row.sessionState === 'running').length
      const total = Number(data?.history?.total)
      return { rows, online, streaming, historyTotal: Number.isFinite(total) && total > 0 ? total : 0 }
    }

    const centerSummaryTextOf = ({ rows, online, streaming }) => {
      if (!Array.isArray(rows) || rows.length === 0) return '尚未发现已连接的设备'
      if (online === 0) return '发现了 ' + rows.length + ' 台设备，但当前都不在线'
      if (streaming > 0) return online + ' 台设备在线，' + streaming + ' 台正在投屏'
      return online + ' 台设备在线，尚未开始投屏'
    }

    /** 最近操作的一行视图：时间、动作、设备、结果与说明，供中心页与测试共用。 */
    const centerHistoryViewOf = (record, now = Date.now()) => {
      if (!record || typeof record !== 'object') return null
      const pending = record.pending === true
      const ok = record.ok === true
      const tone = pending ? 'warn' : ok ? 'ok' : 'danger'
      const device = record.device?.displayName || record.device?.model || record.device?.serial || record.device?.deviceId || ''
      const summaryParts = [record.summary, record.errorCode ? '错误码 ' + record.errorCode : '']
        .filter((part) => typeof part === 'string' && part.trim().length > 0)
      return {
        id: record.id || (String(record.time || '') + ':' + String(record.action || '')),
        pending, ok, tone,
        resultLabel: pending ? '进行中' : ok ? '成功' : '失败',
        action: actionLabelOf(record.action),
        subtitle: [device, sourceLabelOf(record.source)].filter(Boolean).join(' · '),
        summary: summaryParts.join(' · '),
        time: formatHistoryTime(record.time, now) || '—',
        title: historySummaryOf(record)
      }
    }

    /**
     * 「易控」设备与操作中心（DSH main 主面板）。
     * 入口点击只由 DSH 选中本面板；页面数据请求全部为 GET。只有用户显式点击设备/侧栏按钮时，
     * 才复用既有 right.openTab 与自动打开请求队列打开右侧手机页签并聚焦/连接目标设备。
     */
    /** 打开右侧手机页签：兼容全局主面板占满主区域、会话尚未挂载的时机；旧中心与嵌入操作台共用。 */
    /** 打开右侧手机页签：兼容全局主面板占满主区域、会话尚未挂载的时机；旧中心与嵌入操作台共用。 */
    const openPhoneSidebar = (device) => {
      const right = rightSidebarRef.current
      if (!right || typeof right.openTab !== 'function') return
      const reveal = () => {
        right.openTab(TAB_KIND)
        if (device && device.platform && device.serial) {
          emitAutoOpenRequest({
            deviceId: deviceKeyOf(device), platform: device.platform, serial: device.serial,
            action: 'center-open', at: Date.now()
          })
        }
      }
      const expandFallback = () => {
        try {
          if (typeof right.toggleExpanded === 'function' && right.isExpanded?.() !== true) right.toggleExpanded()
        } catch {}
      }
      let timer = null
      try {
        const mounted = right.mounted
        const hasMountedSession = !mounted || typeof mounted.getSnapshot !== 'function' || mounted.getSnapshot() !== undefined
        if (hasMountedSession) { reveal(); return }
        // 全局主面板占满主区域时，右侧栏尚未挂载会话；先切回当前会话再等它挂载后打开手机页签。
        const layout = layoutRef.current
        const activePanelId = layout?.panelInfo?.getSnapshot?.()?.activePanelId
        if (activePanelId == null || typeof layout?.selectPanel !== 'function') { expandFallback(); return }
        // 切回会话会先卸载中心宿主：给交接加有超时的保护，防止下一帧侧栏挂载前被当成最后入口退出而断开。
        let releaseHold = null
        try { releaseHold = currentPhoneWorkspace?.holdCleanup?.(3000) ?? null } catch {}
        const retreat = () => {
          try { releaseHold?.() } catch {}
          releaseHold = null
          expandFallback()
        }
        let settled = false
        let stop = null
        const finish = () => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimeout(timer)
          timer = null
          try { stop?.() } catch {}
          stop = null
          try { reveal() } catch { retreat() }
        }
        const check = () => {
          if (settled) return
          let current
          try { current = mounted.getSnapshot() } catch { return }
          if (current !== undefined) finish()
        }
        if (typeof mounted.subscribe === 'function') {
          try { stop = mounted.subscribe(check) } catch {}
        }
        layout.selectPanel(null)
        check()
        if (!settled) {
          timer = setTimeout(() => {
            timer = null
            check()
            if (!settled) {
              settled = true
              try { stop?.() } catch {}
              stop = null
              retreat()
            }
          }, 400)
        }
      } catch {
        expandFallback()
      }
    }
    /** 中心主面板内的共享操作台入口：挂载即登记可见主机，卸载只释放本入口。 */
    function CenterPhoneWorkspace({ workspace, panelId }) {
      const hostId = 'center'
      useEffect(() => {
        const release = workspace.registerHost({ id: hostId, kind: 'center' })
        workspace.setHostVisible(hostId, true)
        return () => { workspace.setHostVisible(hostId, false); release() }
      }, [workspace])
      return h('section', { className: 'ecp-center__workspace', id: panelId || undefined, 'aria-label': '手机操作台' }, [
        h('div', { key: 'head', className: 'ecp-center__workspace-head' }, [
          h('div', { key: 'titles', className: 'ecp-center__workspace-titles' }, [
            h('h2', { key: 'title', className: 'ecp-center__section-title' }, '手机操作台'),
            h('span', { key: 'hint', className: 'ecp-center__workspace-hint' }, '直接连接和操作；与右侧栏共享设备、会话与操作状态')
          ]),
          h('button', { key: 'side', type: 'button', className: 'ecp-center__section-action', onClick: () => openPhoneSidebar(null) }, '也可在侧栏打开 ↗')
        ]),
        h('div', { key: 'view', className: 'ecp-center__workspace-view' }, h(PhoneWorkspaceView, {
          workspace, hostId, visible: true, showHistory: false, embedded: true
        }))
      ])
    }

    function CenterPanel({ workspace = currentPhoneWorkspace, visible = true } = {}) {
      const [status, setStatus] = useState(null)
      const [statusLoading, setStatusLoading] = useState(true)
      const [statusRefreshing, setStatusRefreshing] = useState(false)
      const [statusError, setStatusError] = useState('')
      const [updatedAt, setUpdatedAt] = useState(0)
      const [notice, setNotice] = useState('')
      const [draggingColumn, setDraggingColumn] = useState('')
      const [centerLayout, setCenterLayout] = useState(loadCenterLayout)
      const centerLayoutRef = useRef(centerLayout)
      centerLayoutRef.current = centerLayout
      const centerInnerRef = useRef(null)
      const centerDragStopRef = useRef(null)
      const statusSeqRef = useRef(0)
      const statusAbortRef = useRef(null)
      const statusBusyRef = useRef(false)
      const historyBoundsRef = useRef(null)
      const historyFeed = usePhoneHistoryFeed({ visible, pollMs: CENTER_REFRESH_MS })
      const historyPanelPreference = useHistoryPanelPreference()
      const historyCollapsed = historyPanelPreference.collapsed
      const refreshHistory = historyFeed.refresh

      const loadStatus = useCallback(async (mode = 'auto') => {
        if (mode === 'auto' && statusBusyRef.current) return
        const seq = ++statusSeqRef.current
        try { statusAbortRef.current?.abort() } catch {}
        let controller = null
        try { controller = new AbortController() } catch {}
        statusAbortRef.current = controller
        statusBusyRef.current = true
        if (mode === 'initial') setStatusLoading(true)
        if (mode === 'refresh') setStatusRefreshing(true)
        try {
          const response = await fetch(BASE + '/status', { method: 'GET', cache: 'no-store', signal: controller?.signal })
          let data = null
          try { data = await response.json() } catch {}
          if (!response.ok) throw new Error((data && data.error) || ('设备状态读取失败（' + response.status + '）'))
          if (seq !== statusSeqRef.current) return
          setStatus(data && typeof data === 'object' ? data : {})
          setStatusError('')
          setStatusLoading(false)
          setUpdatedAt(Date.now())
        } catch (failure) {
          if (seq !== statusSeqRef.current || failure?.name === 'AbortError') return
          setStatusError(failure?.message || '设备状态读取失败')
          setStatusLoading(false)
        } finally {
          if (seq === statusSeqRef.current) {
            statusBusyRef.current = false
            if (mode === 'refresh') setStatusRefreshing(false)
          }
        }
      }, [])

      useEffect(() => {
        void loadStatus('initial')
        return () => {
          statusSeqRef.current += 1
          try { statusAbortRef.current?.abort() } catch {}
        }
      }, [loadStatus])

      useEffect(() => {
        const tick = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          void loadStatus('auto')
        }
        const timer = setInterval(tick, CENTER_REFRESH_MS)
        const onVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') tick()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
        return () => {
          clearInterval(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [loadStatus])

      useEffect(() => {
        if (notice === '正在刷新…' && updatedAt > 0) setNotice('已更新')
      }, [updatedAt, notice])

      const refreshAll = useCallback(() => {
        setNotice('正在刷新…')
        void loadStatus('refresh')
        void refreshHistory()
      }, [loadStatus, refreshHistory])

      useEffect(() => () => { try { centerDragStopRef.current?.() } catch {} }, [])
      const writeCenterLayout = useCallback((next, persist = false) => {
        const normalized = normalizeCenterLayout(next)
        centerLayoutRef.current = normalized
        setCenterLayout(normalized)
        if (persist) saveCenterLayout(normalized)
      }, [])
      const columnRatioOf = (kind) => {
        const current = centerLayoutRef.current
        if (kind === 'history') return current.history
        return (centerInnerRef.current?.closest?.('.ecp-center')?.clientWidth || 0) >= 2400 ? current.studioRail : current.rail
      }
      const setColumnRatio = (kind, value, persist) => {
        const current = centerLayoutRef.current
        if (kind === 'history') writeCenterLayout({ ...current, history: value }, persist)
        else if ((centerInnerRef.current?.closest?.('.ecp-center')?.clientWidth || 0) >= 2400) writeCenterLayout({ ...current, studioRail: value }, persist)
        else writeCenterLayout({ ...current, rail: value }, persist)
      }
      const columnLimits = (kind) => kind === 'history' ? [0.16, 0.38] : ((centerInnerRef.current?.closest?.('.ecp-center')?.clientWidth || 0) >= 2400 ? [0.11, 0.32] : [0.14, 0.42])
      const handleColumnPointerDown = (kind, event) => {
        if (event.button !== undefined && event.button !== 0 && event.pointerType !== 'touch') return
        const target = event.currentTarget
        const pointerId = event.pointerId
        const startX = Number(event.clientX) || 0
        const startRatio = columnRatioOf(kind)
        const width = Math.max(1, Number(centerInnerRef.current?.clientWidth) || 1)
        const [min, max] = columnLimits(kind)
        const initial = centerLayoutRef.current
        const previousUserSelect = typeof document !== 'undefined' && document.body?.style ? document.body.style.userSelect : ''
        try { event.preventDefault?.(); if (typeof document !== 'undefined' && document.body?.style) document.body.style.userSelect = 'none' } catch {}
        try { target?.setPointerCapture?.(pointerId) } catch {}
        centerDragStopRef.current?.()
        setDraggingColumn(kind)
        const same = (ev) => pointerId === undefined || ev?.pointerId === undefined || ev.pointerId === pointerId
        const move = (ev) => {
          if (!same(ev)) return
          try { ev.preventDefault?.() } catch {}
          const dx = Number(ev.clientX) - startX
          const next = Math.min(max, Math.max(min, startRatio + (kind === 'history' ? -dx : dx) / width))
          setColumnRatio(kind, next, false)
        }
        const finish = (ev) => {
          if (ev && !same(ev)) return
          cleanup()
          saveCenterLayout(centerLayoutRef.current)
        }
        const cancel = () => { cleanup(); writeCenterLayout(initial, false) }
        const lost = () => cancel()
        let cleanup = () => {}
        cleanup = () => {
          try { window.removeEventListener?.('pointermove', move) } catch {}
          try { window.removeEventListener?.('pointerup', finish) } catch {}
          try { window.removeEventListener?.('pointercancel', cancel) } catch {}
          try { target?.removeEventListener?.('lostpointercapture', lost) } catch {}
          try { target?.releasePointerCapture?.(pointerId) } catch {}
          try { if (typeof document !== 'undefined' && document.body?.style) document.body.style.userSelect = previousUserSelect } catch {}
          setDraggingColumn('')
          if (centerDragStopRef.current === cleanup) centerDragStopRef.current = null
        }
        centerDragStopRef.current = cleanup
        try { target?.addEventListener?.('lostpointercapture', lost) } catch {}
        try { window.addEventListener?.('pointermove', move, { passive: false }) } catch {}
        try { window.addEventListener?.('pointerup', finish) } catch {}
        try { window.addEventListener?.('pointercancel', cancel) } catch {}
      }
      const handleColumnKey = (kind, event) => {
        const keys = kind === 'history' ? ['ArrowLeft', 'ArrowRight', 'Home', 'End'] : ['ArrowLeft', 'ArrowRight', 'Home', 'End']
        if (!keys.includes(event.key)) return
        try { event.preventDefault() } catch {}
        const [min, max] = columnLimits(kind)
        const current = columnRatioOf(kind)
        const width = Math.max(1, Number(centerInnerRef.current?.clientWidth) || 1)
        const step = (event.shiftKey ? 32 : 16) / width
        let next = current
        if (event.key === 'Home') next = min
        else if (event.key === 'End') next = max
        else { const toward = event.key === 'ArrowRight' ? 1 : -1; next = current + toward * (kind === 'history' ? -step : step) }
        setColumnRatio(kind, next, true)
      }
      const resetColumn = (kind) => {
        const [min, max] = columnLimits(kind)
        const value = Math.min(max, Math.max(min, kind === 'history' ? DEFAULT_CENTER_LAYOUT.history : ((centerInnerRef.current?.closest?.('.ecp-center')?.clientWidth || 0) >= 2400 ? DEFAULT_CENTER_LAYOUT.studioRail : DEFAULT_CENTER_LAYOUT.rail)))
        setColumnRatio(kind, value, true)
      }
      const summary = useMemo(() => centerSummaryOf(status), [status])
      const busy = statusRefreshing
      const serviceAlerts = []
      if (status) {
        const adb = status.adb || {}
        if (adb.ok === false) {
          serviceAlerts.push({
            key: 'adb', tone: adb.preparing ? 'warn' : 'danger',
            text: adb.preparing ? 'Android 设备服务正在准备，请稍候刷新。' : 'Android 设备服务不可用：' + (adb.error || 'ADB 未就绪')
          })
        }
        const ios = status.ios || {}
        if (ios.ok === false) {
          serviceAlerts.push({
            key: 'ios', tone: 'warn',
            text: ios.error ? 'iOS 设备服务不可用：' + ios.error : 'iOS 设备服务正在准备，iPhone 可能会暂时不可见。'
          })
        }
      }
      const alertNode = (key, tone, text, onRetry) => h('div', { key, className: 'ecp-center__alert', 'data-tone': tone, role: tone === 'danger' ? 'alert' : 'status' }, [
        h('span', { key: 'icon', className: 'ecp-center__alert-icon' }, h(CenterGlyph, { name: 'alert', size: 16 })),
        h('div', { key: 'text', className: 'ecp-center__alert-text' }, [
          h('span', { key: 'copy' }, text),
          onRetry ? ' ' : null,
          onRetry ? h('button', { key: 'retry', type: 'button', className: 'ecp-center__link-btn', disabled: busy, onClick: onRetry }, '重试') : null
        ])
      ])

      const stateNode = ({ key, icon, title, desc, actions, role }) => h('div', { key, className: 'ecp-center__state', role }, [
        h('span', { key: 'icon', className: 'ecp-center__state-icon' }, h(CenterGlyph, { name: icon, size: 20 })),
        h('p', { key: 'title', className: 'ecp-center__state-title' }, title),
        h('p', { key: 'desc', className: 'ecp-center__state-desc' }, desc),
        actions && actions.length ? h('div', { key: 'actions', className: 'ecp-center__state-actions' }, actions) : null
      ])

      const deviceNodes = []
      deviceNodes.push(h('div', { key: 'section-head', className: 'ecp-center__section-head' }, [
        h('h2', { key: 'title', className: 'ecp-center__section-title' }, [
          '设备',
          status ? h('span', { key: 'count', className: 'ecp-center__section-count' }, String(summary.rows.length)) : null
        ]),
        h('button', { key: 'open', type: 'button', className: 'ecp-center__section-action', onClick: () => openPhoneSidebar(null) }, [
          h('span', { key: 'label' }, '打开手机侧栏'),
          h(CenterGlyph, { key: 'icon', name: 'arrow-up-right', size: 13 })
        ])
      ]))
      for (const alert of serviceAlerts) deviceNodes.push(alertNode('service-' + alert.key, alert.tone, alert.text, () => { void loadStatus('refresh') }))
      if (statusError && status) deviceNodes.push(alertNode('status-retry', 'danger', '设备状态刷新失败：' + statusError, () => { void loadStatus('refresh') }))
      if (statusLoading && !status) {
        deviceNodes.push(h('div', { key: 'loading', className: 'ecp-center__skeleton', 'aria-busy': 'true' }, [
          h('span', { key: 'sr', className: 'ecp-center__sr-only' }, '正在加载设备…'),
          h('div', { key: 'a', className: 'ecp-center__skeleton-card', 'aria-hidden': 'true' }),
          h('div', { key: 'b', className: 'ecp-center__skeleton-card', 'aria-hidden': 'true' })
        ]))
      } else if (statusError && !status) {
        deviceNodes.push(stateNode({
          key: 'error', icon: 'alert', role: 'alert', title: '设备状态读取失败', desc: statusError,
          actions: [h('button', { key: 'retry', type: 'button', className: 'ecp-center__btn ecp-center__btn--primary', disabled: busy, onClick: () => { void loadStatus('refresh') } }, busy ? '正在重试…' : '重试')]
        }))
      } else if (summary.rows.length === 0) {
        deviceNodes.push(stateNode({
          key: 'empty', icon: 'phone', title: '还没有发现设备',
          desc: '用数据线连接 Android 手机并开启 USB 调试，或接入 iPhone 后点击刷新。也可以先在手机侧栏查看连接指引。',
          actions: [
            h('button', { key: 'refresh', type: 'button', className: 'ecp-center__btn ecp-center__btn--primary', disabled: busy, onClick: refreshAll }, busy ? '正在刷新…' : '刷新设备'),
            h('button', { key: 'open', type: 'button', className: 'ecp-center__btn ecp-center__btn--ghost', onClick: () => openPhoneSidebar(null) }, '打开手机侧栏')
          ]
        }))
      } else {
        deviceNodes.push(h('ul', { key: 'devices', className: 'ecp-center__devices', 'aria-label': '已发现的设备' }, summary.rows.map((row) => h('li', {
          key: row.key, className: 'ecp-center__device', 'data-testid': 'ecp-center-device', 'data-platform': row.platform
        }, [
          h('div', { key: 'top', className: 'ecp-center__device-top' }, [
            h('div', { key: 'id', className: 'ecp-center__device-id' }, [
              h('span', { key: 'platform', className: 'ecp-center__platform', 'aria-hidden': true }, h(CenterGlyph, { name: 'phone', size: 19 })),
              h('div', { key: 'copy', className: 'ecp-center__device-copy' }, [
                h('h3', { key: 'name', className: 'ecp-center__device-name', title: row.name }, row.name),
                h('div', { key: 'meta', className: 'ecp-center__device-meta' }, [row.platformLabel, row.serial].filter(Boolean).join(' · '))
              ])
            ]),
            h('span', { key: 'status', className: 'ecp-center__status', 'data-tone': row.tone }, row.label)
          ]),
          h('div', { key: 'actions', className: 'ecp-center__device-actions' }, [
            h('button', {
              key: 'open', type: 'button',
              className: 'ecp-center__btn ' + (row.online ? 'ecp-center__btn--primary' : 'ecp-center__btn--ghost'),
              'aria-label': workspace
                ? (row.sessionState === 'running' ? '在易控中心查看 ' : '在易控中心打开 ') + row.name + ' 的投屏'
                : (row.sessionState === 'running' ? '查看 ' : '打开 ') + row.name + ' 的手机页签',
              disabled: Boolean(workspace && (!row.online || !row.serial)),
              onClick: () => openRow(row)
            }, [
              h(CenterGlyph, { key: 'icon', name: workspace ? 'phone' : 'arrow-up-right', size: 15 }),
              h('span', { key: 'label' }, row.sessionState === 'running' ? (workspace ? '查看操作台' : '查看投屏') : row.online ? (workspace ? '在此打开投屏' : '打开投屏') : '在手机侧栏处理')
            ])
          ])
        ]))))
      }

      const openPhoneHere = (row) => {
        if (!workspace || !row || !row.online || !row.serial) return
        workspace.activateHost('center')
        const current = workspace.getState()
        const existing = current.sessions.find((item) => item.serial === row.serial && (item.platform ?? 'android') === row.platform)
        if (existing && existing.state === 'running') { void workspace.focusDevice(existing.deviceId, true); return }
        void workspace.connectTarget({ targetPlatform: row.platform || 'android', targetSerial: row.serial, maxSize: current.quality, syncSelection: true })
      }
      const openRow = workspace ? openPhoneHere : openPhoneSidebar

      return h('div', { className: 'ecp-center', 'data-testid': 'ecp-center' }, [
        h('div', { key: 'inner', ref: centerInnerRef, className: 'ecp-center__inner', 'data-layout-dragging': draggingColumn || undefined, 'data-history-collapsed': historyCollapsed ? 'true' : undefined, style: { '--center-rail': `${(centerLayout.rail * 100).toFixed(3)}%`, '--center-studio-rail': `${(centerLayout.studioRail * 100).toFixed(3)}%`, '--center-history': `${(centerLayout.history * 100).toFixed(3)}%` } }, [
          h('header', { key: 'header', className: 'ecp-center__header' }, [
            h('div', { key: 'identity', className: 'ecp-center__identity' }, [
              h('div', { key: 'logo', className: 'ecp-center__logo', 'aria-hidden': true }, h(BrandMark, { size: 24 })),
              h('div', { key: 'titles', className: 'ecp-center__titles' }, [
                h('h1', { key: 'title', className: 'ecp-center__title' }, '易控'),
                h('p', { key: 'subtitle', className: 'ecp-center__subtitle' }, '设备与操作中心')
              ])
            ]),
            h('div', { key: 'side', className: 'ecp-center__header-side' }, [
              h('span', { key: 'updated', className: 'ecp-center__updated' }, updatedAt ? ('更新于 ' + formatHistoryTime(updatedAt)) : (statusLoading ? '正在读取…' : '尚未更新')),
              h('button', { key: 'refresh', type: 'button', className: 'ecp-center__btn ecp-center__btn--ghost', disabled: busy, onClick: refreshAll, 'aria-label': '刷新设备状态与操作记录' }, [
                h(CenterGlyph, { key: 'icon', name: 'refresh', size: 15, className: busy ? 'ecp-center__spin' : undefined }),
                h('span', { key: 'label' }, busy ? '刷新中…' : '刷新')
              ])
            ])
          ]),
          h('section', { key: 'summary', className: 'ecp-center__summary', 'aria-label': '设备概览' }, [
            h('div', { key: 'main', className: 'ecp-center__summary-main' }, [
              h('span', { key: 'dot', className: 'ecp-center__summary-dot', 'data-idle': !status || summary.online === 0 ? 'true' : 'false', 'aria-hidden': true }),
              h('span', { key: 'text', className: 'ecp-center__summary-text' }, status ? centerSummaryTextOf(summary) : (statusError ? '设备状态暂时不可用' : '正在读取设备状态…'))
            ]),
            h('div', { key: 'metrics', className: 'ecp-center__metrics', role: 'group', 'aria-label': '数量概览' }, [
              h('span', { key: 'devices', className: 'ecp-center__metric' }, [h('strong', { key: 'n' }, String(summary.rows.length)), h('span', { key: 'l' }, '台设备')]),
              h('span', { key: 'streams', className: 'ecp-center__metric' }, [h('strong', { key: 'n' }, String(summary.streaming)), h('span', { key: 'l' }, '台投屏中')]),
              h('span', { key: 'history', className: 'ecp-center__metric' }, [h('strong', { key: 'n' }, status ? String(summary.historyTotal) : '—'), h('span', { key: 'l' }, '条历史')])
            ])
          ]),
          h('div', { key: 'rail-divider', className: 'ecp-center__divider ecp-center__divider--rail', role: 'separator', tabIndex: 0, 'aria-label': '调整设备栏宽度', 'aria-orientation': 'vertical', 'aria-controls': 'ecp-center-workspace', 'aria-valuemin': Math.round(columnLimits('rail')[0] * 100), 'aria-valuemax': Math.round(columnLimits('rail')[1] * 100), 'aria-valuenow': Math.round(columnRatioOf('rail') * 100), 'aria-valuetext': `设备栏约占 ${Math.round(columnRatioOf('rail') * 100)}%`, title: '拖动调整设备栏与工作区的宽度；方向键微调，双击恢复默认', onPointerDown: (event) => handleColumnPointerDown('rail', event), onKeyDown: (event) => handleColumnKey('rail', event), onDoubleClick: () => resetColumn('rail') }),
          !historyCollapsed ? h('div', { key: 'history-divider', className: 'ecp-center__divider ecp-center__divider--history', role: 'separator', tabIndex: 0, 'aria-label': '调整操作历史宽度', 'aria-orientation': 'vertical', 'aria-controls': 'ecp-center-history', 'aria-valuemin': Math.round(columnLimits('history')[0] * 100), 'aria-valuemax': Math.round(columnLimits('history')[1] * 100), 'aria-valuenow': Math.round(centerLayout.history * 100), 'aria-valuetext': `操作历史约占 ${Math.round(centerLayout.history * 100)}%`, title: '拖动调整操作历史与工作区的宽度；方向键微调，双击恢复默认', onPointerDown: (event) => handleColumnPointerDown('history', event), onKeyDown: (event) => handleColumnKey('history', event), onDoubleClick: () => resetColumn('history') }) : null,
          workspace ? h(CenterPhoneWorkspace, { key: 'workspace', workspace, panelId: 'ecp-center-workspace' }) : null,
          h('div', { key: 'grid', className: 'ecp-center__grid' }, [
            h('section', { key: 'devices', className: 'ecp-center__column', 'aria-label': '设备' }, deviceNodes),
            h('section', { key: 'history', ref: historyBoundsRef, id: 'ecp-center-history', className: 'ecp-center__column ecp-center__history-scope', 'data-history-bounds': 'true', 'aria-label': '操作历史' }, [
              h('div', { key: 'shared-history', className: 'ecp-center__history-shell' }, PhoneHistory({
                records: historyFeed.records, total: historyFeed.total, loading: historyFeed.loading, loadingMore: historyFeed.loadingMore,
                error: historyFeed.error, enabled: historyFeed.enabled, clearing: historyFeed.clearing,
                onRefresh: historyFeed.refresh, onLoadMore: historyFeed.loadMore, onClear: historyFeed.clear,
                boundsRef: historyBoundsRef
              }))
            ])
          ]),
          h('span', { key: 'live', className: 'ecp-center__sr-only', 'aria-live': 'polite' }, notice)
        ])
      ])
    }

    const PLUGIN_CONFIG_KEY = 'easy-control-phone'

    /**
     * 已安装插件详情页配置区（plugins.bundle.config）：左侧「易控」入口开关与“操作手机时自动打开侧栏并投屏”开关。
     * DSH 0.4.x 的 bundle 详情页只传 view；表单由本插件在注册时通过 configForms 注入。
     * 同时兼容详情页按 PluginConfigViewProps 契约传入 form: { state, mutate } 的实现。
     */
    function PhoneBundleConfigPage({ view, form: pageForm, configForm }) {
      if (view !== 'page') return null
      return h(PhoneBundleConfigForm, { pageForm, configForm })
    }

    function PhoneBundleConfigForm({ pageForm, configForm }) {
      const reactiveForm = configForm && typeof configForm.getSnapshot === 'function' && typeof configForm.subscribe === 'function'
        ? configForm
        : null
      const [snapshot, setSnapshot] = useState(() => reactiveForm?.getSnapshot?.() ?? { status: 'loading' })
      const [saving, setSaving] = useState(false)
      const [message, setMessage] = useState('')
      useEffect(() => {
        if (!reactiveForm) return undefined
        setSnapshot(reactiveForm.getSnapshot?.() ?? { status: 'loading' })
        return reactiveForm.subscribe(() => setSnapshot(reactiveForm.getSnapshot?.() ?? { status: 'loading' }))
      }, [reactiveForm])
      const active = reactiveForm ? snapshot : (pageForm?.state ?? { status: 'loading' })
      const values = active?.value && typeof active.value === 'object' ? active.value : {}
      const autoOpen = values.autoOpenScreenOnAction === true
      const showLeftEntry = values.showLeftEntry !== false
      // ConfigForm 是实现类实例，必须保留接收者调用（直接取出 mutate 会丢失 this）。
      const mutate = reactiveForm && typeof reactiveForm.mutate === 'function'
        ? (ops) => reactiveForm.mutate(ops)
        : (typeof pageForm?.mutate === 'function' ? (ops) => pageForm.mutate(ops) : null)
      const canWrite = typeof mutate === 'function' && active?.status !== 'unavailable' && active?.writable !== false
      const unavailable = active?.status === 'loading' || !canWrite
      const toggle = async (field, next) => {
        if (typeof mutate !== 'function' || saving) return
        setSaving(true)
        setMessage('')
        try {
          const accepted = await mutate([{ op: 'set', path: [field], value: next }])
          setMessage(accepted ? (next ? '已开启' : '已关闭') : '保存被宿主拒绝')
          if (accepted) {
            if (field === 'autoOpenScreenOnAction') autoOpenEnabledRef.current = next === true
            if (field === 'showLeftEntry') centerEntryState.set(next === true)
          }
        } catch (failure) {
          setMessage(failure?.message ?? '保存失败')
        } finally {
          setSaving(false)
        }
      }
      return h('section', { className: 'dpm-settings', 'aria-label': '易控设置' }, [
        h('div', { key: 'head', className: 'dpm-settings__head' }, '易控 · 快捷入口与侧栏'),
        h('label', { key: 'showLeftEntry', className: 'dpm-settings-row', 'data-setting': 'showLeftEntry' }, [
          h('span', { key: 'text', className: 'dpm-settings-row__text' }, [
            h('span', { key: 'title', className: 'dpm-settings-row__title' }, '在左侧快捷入口显示「易控」'),
            h('span', { key: 'desc', className: 'dpm-settings-row__desc' }, '开启后，左侧快捷入口会显示「易控」，点击即可在主区域打开设备与操作中心，不会打开右侧栏。关闭后仅隐藏该入口，不影响原有手机页签与操作历史。')
          ]),
          h('input', {
            key: 'toggle', type: 'checkbox', role: 'switch', className: 'dpm-settings-toggle', 'aria-label': '在左侧快捷入口显示「易控」',
            checked: showLeftEntry, disabled: unavailable || saving, 'data-testid': 'setting-showLeftEntry',
            onChange: (event) => { void toggle('showLeftEntry', event.target.checked) }
          })
        ]),
        h('label', { key: 'autoOpenScreenOnAction', className: 'dpm-settings-row', 'data-setting': 'autoOpenScreenOnAction' }, [
          h('span', { key: 'text', className: 'dpm-settings-row__text' }, [
            h('span', { key: 'title', className: 'dpm-settings-row__title' }, '操作手机时自动打开侧栏并投屏'),
            h('span', { key: 'desc', className: 'dpm-settings-row__desc' }, '开启后，AI 模型对指定手机执行点击、滑动、按键、输入、截屏等操作时，自动打开侧栏的手机页签并连接该设备；若已在手机页签，会为当前操作设备补连接或切换焦点；正在展示同一设备时不重复切换。')
          ]),
          h('input', {
            key: 'toggle', type: 'checkbox', role: 'switch', className: 'dpm-settings-toggle', 'aria-label': '操作手机时自动打开侧栏并投屏',
            checked: autoOpen, disabled: unavailable || saving, 'data-testid': 'setting-autoOpenScreenOnAction',
            onChange: (event) => { void toggle('autoOpenScreenOnAction', event.target.checked) }
          })
        ]),
        message ? h('div', { key: 'msg', className: 'dpm-settings__msg' }, message) : null,
        active?.status === 'unavailable' ? h('div', { key: 'unavail', className: 'dpm-settings__msg' }, '当前宿主未提供可写的插件设置命名空间') : null
      ])
    }

    function apply(ctx) {
      // 每次插件加载只创建一个工作区；所有入口与事件共享，插件卸载时释放连接与监听。
      const workspace = createPhoneWorkspace()
      currentPhoneWorkspace = workspace
      ctx.effect(() => () => {
        workspace.dispose()
        if (currentPhoneWorkspace === workspace) currentPhoneWorkspace = null
      }, 'easy-control-phone: shared workspace')
      ctx.effect(() => mountStyles(), 'easy-control-phone: styles')
      ctx.inject(['layout'], (owner) => {
        layoutRef.current = owner.get('layout') || null
      })

      // 手机页签跟随到新会话；关闭时按 tabId 只清理该面板建立的设备会话。
      ctx.inject(['sidebarRight'], (owner) => {
        const right = owner.get('sidebarRight')
        rightSidebarRef.current = right
        // 自动打开侧栏并投屏开关：订阅宿主操作事件（SSE）；事件交给当前手机面板按目标设备连接或聚焦。
        owner.effect(() => {
          let source
          let closed = false
          let reconnectTimer
          let busy = false
          if (!right || typeof EventSource === 'undefined') return () => {}
          const connect = () => {
            if (closed) return
            try { source = new EventSource(`${BASE}/events`) } catch { return }
            source.onmessage = (message) => {
              let event
              try { event = JSON.parse(message.data) } catch { return }
              if (event && event.type === 'config') {
                autoOpenEnabledRef.current = event.autoOpenScreenOnAction === true
                if (typeof event.showLeftEntry === 'boolean') centerEntryState.set(event.showLeftEntry)
                return
              }
              if (event && event.type === 'ready') {
                autoOpenEnabledRef.current = event.settings?.autoOpenScreenOnAction === true
                if (typeof event.settings?.showLeftEntry === 'boolean') centerEntryState.set(event.settings.showLeftEntry)
                return
              }
              // 只在 operation-start 触发自动打开，避免同一操作的完成事件重复触发。
              if (!event || event.type !== 'operation-start') return
              if (!event.action || !AUTO_OPEN_ACTIONS.has(event.action)) return
              const device = event.device
              if (!device || !device.platform || !device.serial) return
              const activeKind = typeof right.active === 'function' ? right.active()?.kind : undefined
              const enabled = autoOpenEnabledRef.current === true
              if (!shouldAutoOpenForEvent({ event, enabled, isOpen: Boolean(right.isExpanded?.()), activeKind })) return
              if (busy) return
              busy = true
              try {
                // 未停留在手机页签时才切换/展开；已在手机页签时由 PhonePanel 直接补连接或聚焦。
                if (!(right.isExpanded?.() && activeKind === TAB_KIND)) {
                  try { right.openTab?.(TAB_KIND) } catch {}
                }
                emitAutoOpenRequest({ deviceId: device.deviceId, platform: device.platform, serial: device.serial, action: event.action, at: Date.now() })
              } finally {
                busy = false
              }
            }
            source.onerror = () => {
              try { source?.close?.() } catch {}
              if (!closed) reconnectTimer = setTimeout(connect, 3000)
            }
          }
          const refreshConfig = () => {
            fetch(`${BASE}/config`, { method: 'GET', cache: 'no-store' })
              .then((response) => response.json())
              .then((data) => {
                autoOpenEnabledRef.current = data?.autoOpenScreenOnAction === true
                if (typeof data?.showLeftEntry === 'boolean') centerEntryState.set(data.showLeftEntry)
              })
              .catch(() => {})
          }
          refreshConfig()
          const configTimer = setInterval(refreshConfig, 15000)
          connect()
          return () => {
            closed = true
            clearTimeout(reconnectTimer)
            clearInterval(configTimer)
            try { source?.close?.() } catch {}
          }
        }, 'easy-control-phone: auto-open on phone action')
        let follow = false
        owner.effect(() => {
          let mounted
          const sync = () => {
            const next = right.mounted?.getSnapshot?.()
            if (!next) return
            const changed = mounted !== undefined && mounted !== next
            mounted = next
            const mine = (right.openTabs?.getSnapshot?.() ?? []).some(
              (entry) => entry.sessionId === next && entry.kind === TAB_KIND
            )
            if (mine) {
              follow = true
              return
            }
            if (changed && follow && right.isExpanded?.()) {
              try { right.openTab?.(TAB_KIND) } catch {}
            }
          }
          const dispose = right.mounted?.subscribe?.(sync)
          sync()
          return () => dispose?.()
        }, 'easy-control-phone: follow tab')
        owner.effect(() => {
          if (typeof right.registerCloseHandler !== 'function') return undefined
          return right.registerCloseHandler(TAB_KIND, (sessionId, tab) => {
          const open = right.openTabs?.getSnapshot?.() ?? []
          const sameSidebar = open.filter((entry) => entry.kind === TAB_KIND && entry.sessionId === sessionId)
          if (sameSidebar.some((entry) => entry.tabId !== tab.id)) return
          follow = false
          // 关闭侧栏页签只释放该入口；若中心页仍打开则连续投屏，由工作区继续持有。最后一个入口退出时才清理会话。
          if (tab?.id) workspace.releaseSidebarTab(tab.id)
          })
        }, 'easy-control-phone: close handler')
      })

      ctx.inject(['sidebarRightTabs'], (owner) => {
        const tabs = owner.get('sidebarRightTabs')
        const title = () => '易控'
        owner.effect(() => {
          if (typeof tabs?.register !== 'function') return undefined
          return tabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          keepMounted: true,
          title,
            guide: [{ id: TAB_ID, order: 120, title }]
          })
        }, 'easy-control-phone: sidebar tab type')

        const register = owner.slots.register.bind(owner.slots)
        const SidebarPhonePanel = (props) => h(PhonePanel, { ...props, workspace })
        owner.slots.inject('sidebar.right.pane.tab', () => register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          inject: () => ({})
        }, SidebarPhonePanel))
      })

      // 已安装插件详情页：注册本包的配置入口（key 为包名）；设置页不再注册“易控”分区。
      // 表单通过 DSH configForms 注入（可读写 volatile Config），仅写回 autoOpenScreenOnAction 与 showLeftEntry。
      if (typeof ctx.inject === 'function') {
        ctx.inject(['slots', 'configForms'], (owner) => {
          const forms = owner.get('configForms')
          let configForm = null
          try { configForm = forms?.get?.(PLUGIN_CONFIG_KEY) ?? null } catch {}
          const register = owner.slots.register.bind(owner.slots)
          owner.slots.inject('plugins.bundle.config', () => register({
            name: 'plugins.bundle.config',
            key: PLUGIN_CONFIG_KEY,
            inject: () => ({ configForm })
          }, PhoneBundleConfigPage))
        })
      }

      // DSH 左侧快捷入口：仅在宿主配置已知且 showLeftEntry=true 时注册「易控」主面板与入口图标。
      // 配置切换时释放旧注册并按需重建；关闭或未知时保持零注册，其他入口和原有侧栏页签不受影响。
      ctx.inject(['slots'], (owner) => {
        owner.effect(() => {
          const slots = owner.slots
          if (!slots || typeof slots.register !== 'function' || typeof slots.inject !== 'function') return undefined
          let active = true
          let disposers = []
          const release = () => {
            const pending = disposers
            disposers = []
            for (const dispose of pending.reverse()) {
              try {
                if (typeof dispose === 'function') dispose()
                else if (typeof dispose?.dispose === 'function') dispose.dispose()
              } catch {}
            }
          }
          const sync = () => {
            release()
            if (!active || centerEntryState.visible !== true) return
            const created = []
            try {
              const register = slots.register.bind(slots)
              const mainDisposer = slots.inject('main', () => register({ name: 'main', key: CENTER_PANEL_ID }, CenterPanel))
              if (mainDisposer) created.push(mainDisposer)
              const entryDisposer = slots.inject('sidebar.panellist', () => register({
                name: 'sidebar.panellist', id: CENTER_PANEL_ID, order: CENTER_ENTRY_ORDER, label: () => '易控'
              }, CenterEntryIcon))
              if (entryDisposer) created.push(entryDisposer)
              disposers = created
            } catch (failure) {
              for (const dispose of created.reverse()) {
                try {
                  if (typeof dispose === 'function') dispose()
                  else if (typeof dispose?.dispose === 'function') dispose.dispose()
                } catch {}
              }
            }
          }
          const unsubscribe = centerEntryState.subscribe(sync)
          // 独立读取宿主插件配置：除 SSE 即时更新外，首次加载与传输不可用时也能得到持久化值。
          let stopped = false
          const refreshEntryConfig = () => {
            if (stopped || typeof fetch !== 'function') return
            Promise.resolve()
              .then(() => fetch(BASE + '/config', { method: 'GET', cache: 'no-store' }))
              .then((response) => (response.ok ? response.json() : null))
              .then((data) => {
                if (!stopped && data && typeof data.showLeftEntry === 'boolean') centerEntryState.set(data.showLeftEntry)
              })
              .catch(() => {})
          }
          sync()
          refreshEntryConfig()
          const configTimer = setInterval(refreshEntryConfig, CENTER_REFRESH_MS)
          return () => {
            active = false
            stopped = true
            clearInterval(configTimer)
            unsubscribe()
            release()
          }
        }, 'easy-control-phone: center entry slots')
      })
    }

    exports.apply = apply
    exports.__test = {
      filterHistory, shouldAutoOpenForEvent, actionLabelOf, sourceLabelOf, categoryLabelOf, formatHistoryTime, historySummaryOf, manualControlSummary, manualGestureSummary,
      HISTORY_PANEL_KEY, HISTORY_HEIGHT_MIN, HISTORY_HEIGHT_MAX, HISTORY_HEIGHT_DEFAULT,
      getHistoryPanelPreference, updateHistoryPanelPreference, subscribeHistoryPanelPreference,
      clampHistoryHeight, historyHeightBounds, resizeHistoryHeight, stepHistoryHeight,
      HISTORY_HEIGHT_MAX: HISTORY_HEIGHT_MAX, HISTORY_RATIO_DEFAULT: HISTORY_RATIO_DEFAULT, MAX_WINDOW_WIDTH, MAX_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT, normalizeHistoryPanelState, loadHistoryPanelState, saveHistoryPanelState, historyDayKey, historyDayLabel, createHistoryController, normalizeWindowSize, normalizeCenterLayout, loadCenterLayout, saveCenterLayout, BrandMark,
      CENTER_PANEL_ID, CENTER_ENTRY_ORDER, CENTER_PAGE_SIZE, CENTER_REFRESH_MS, centerEntryState, rightSidebarRef, layoutRef,
      CenterEntryIcon, CenterPanel, CenterPhoneWorkspace, PhoneRuntimeLayer, PhoneWorkspaceView, PhoneHistory, PhoneHistoryPanel, PhonePanel, usePhoneHistoryFeed, createPhoneWorkspace, centerSessionFor, centerDeviceStatusOf, centerDeviceRowsOf,
      centerSummaryOf, centerSummaryTextOf, centerHistoryViewOf, subscribeAutoOpen, emitAutoOpenRequest
    }
    exports.inject = ['slots', 'sidebarRightTabs', 'sidebarRight']
    return module.exports
  }
})
