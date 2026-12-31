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
    const MAX_WINDOW_WIDTH = 1600
    const MAX_WINDOW_HEIGHT = 1600
    const HISTORY_PAGE_SIZE = 500
    // 操作历史面板：折叠状态与列表高度持久化在独立 key；高度按像素限制在合理区间。
    const HISTORY_PANEL_KEY = 'easy-control-phone:history-panel:v1'
    const HISTORY_HEIGHT_MIN = 72
    const HISTORY_HEIGHT_MAX = 520
    const HISTORY_HEIGHT_DEFAULT = 220
    const HISTORY_HEIGHT_RESERVED = 220
    // 自动打开投屏的开关与当前画质（由 apply 层事件监听与 PhonePanel 共享）。
    const autoOpenEnabledRef = { current: false }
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
    const filterHistory = (records, { device = '', action = '', source = '', category = '', query = '' } = {}) => {
      const deviceNeedle = String(device || '').trim().toLowerCase()
      const actionNeedle = String(action || '').trim().toLowerCase()
      const sourceNeedle = String(source || '').trim().toLowerCase()
      const categoryNeedle = String(category || '').trim().toLowerCase()
      const queryNeedle = String(query || '').trim().toLowerCase()
      return (Array.isArray(records) ? records : []).filter((record) => {
        if (!record || typeof record !== 'object') return false
        if (actionNeedle && actionNeedle !== 'all') {
          if (String(record.action || '').toLowerCase() !== actionNeedle && String(record.title || '').toLowerCase() !== actionNeedle) return false
        }
        if (sourceNeedle && sourceNeedle !== 'all' && String(record.source || 'plugin').toLowerCase() !== sourceNeedle) return false
        if (categoryNeedle && categoryNeedle !== 'all' && String(record.category || 'operation').toLowerCase() !== categoryNeedle) return false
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
    const normalizeWindowSize = (value, maxWidth = MAX_WINDOW_WIDTH) => {
      const width = Number(value?.width)
      const height = Number(value?.height)
      if (!Number.isFinite(width) || !Number.isFinite(height)) return null
      const available = Number.isFinite(maxWidth) && maxWidth > 0
        ? Math.floor(maxWidth)
        : MAX_WINDOW_WIDTH
      const upperWidth = Math.max(200, Math.min(MAX_WINDOW_WIDTH, available))
      const lowerWidth = Math.min(MIN_WINDOW_WIDTH, upperWidth)
      return {
        width: Math.round(Math.min(upperWidth, Math.max(lowerWidth, width))),
        height: Math.round(Math.min(MAX_WINDOW_HEIGHT, Math.max(MIN_WINDOW_HEIGHT, height)))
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
      const upper = Number.isFinite(rawMax)
        ? Math.max(HISTORY_HEIGHT_MIN, Math.min(HISTORY_HEIGHT_MAX, Math.floor(rawMax)))
        : HISTORY_HEIGHT_MAX
      const numeric = typeof value === 'number' ? value : NaN
      if (!Number.isFinite(numeric)) return Math.min(HISTORY_HEIGHT_DEFAULT, upper)
      return Math.round(Math.min(upper, Math.max(HISTORY_HEIGHT_MIN, numeric)))
    }

    /** 依据面板可视高度计算历史列表可用的最小/最大高度，给上方投屏与底部工具栏预留空间。 */
    const historyHeightBounds = (panelHeight) => {
      const height = Number(panelHeight)
      const available = Number.isFinite(height) && height > 0
        ? Math.floor(height - HISTORY_HEIGHT_RESERVED)
        : HISTORY_HEIGHT_MAX
      return {
        min: HISTORY_HEIGHT_MIN,
        max: Math.max(HISTORY_HEIGHT_MIN, Math.min(HISTORY_HEIGHT_MAX, available))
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
      const upper = Number.isFinite(rawMax)
        ? Math.max(HISTORY_HEIGHT_MIN, Math.min(HISTORY_HEIGHT_MAX, Math.floor(rawMax)))
        : HISTORY_HEIGHT_MAX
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

    /** 规范化历史面板持久化状态；旧版/缺失/非法值回退为展开 + 默认高度。 */
    const normalizeHistoryPanelState = (value) => {
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      const rawHeight = typeof source.height === 'number' ? source.height : NaN
      return {
        collapsed: source.collapsed === true,
        height: Number.isFinite(rawHeight) ? clampHistoryHeight(rawHeight) : HISTORY_HEIGHT_DEFAULT
      }
    }

    const loadHistoryPanelState = () => {
      try {
        if (typeof localStorage === 'undefined') return normalizeHistoryPanelState(null)
        const raw = localStorage.getItem(HISTORY_PANEL_KEY)
        if (!raw) return normalizeHistoryPanelState(null)
        return normalizeHistoryPanelState(JSON.parse(raw))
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

    /**
     * 操作历史请求控制器：轮询读取与清除共用递增请求序号。
     * 清除开始即推进序号并标记 clearing，清除期间的轮询被跳过；清除成功后再推进一次序号，
     * 使清除前发出的所有旧 GET 响应（即使随后才返回）无法写回旧列表。
     * 清除失败时保留现有记录并给出错误，下一次轮询可恢复。
     */
    const createHistoryController = ({ fetchImpl, onChange, pageSize = HISTORY_PAGE_SIZE } = {}) => {
      let state = { records: [], enabled: true, loading: false, error: '', clearing: false }
      let seq = 0
      let clearing = false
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
      const load = async () => {
        if (clearing) return
        const requestSeq = ++seq
        patch({ loading: true })
        try {
          const response = await doFetch(`${BASE}/history?limit=${pageSize}`, { method: 'GET', cache: 'no-store' })
          const data = await readJson(response)
          if (!response.ok) throw new Error(data?.error ?? `历史读取失败（${response.status}）`)
          if (clearing || requestSeq !== seq) return
          patch({
            records: Array.isArray(data.records) ? data.records : [],
            enabled: data.enabled !== false,
            error: '',
            loading: false
          })
        } catch (failure) {
          if (clearing || requestSeq !== seq) return
          patch({ error: failure?.message ?? '历史读取失败', loading: false })
        }
      }
      const clear = async () => {
        if (clearing) return false
        clearing = true
        seq += 1
        patch({ clearing: true, error: '' })
        try {
          const response = await doFetch(`${BASE}/history`, { method: 'DELETE', cache: 'no-store' })
          const data = await readJson(response)
          if (!response.ok) throw new Error(data?.error ?? `清除历史失败（${response.status}）`)
          if (data?.ok !== true) throw new Error(data?.error ?? '清除历史失败：服务端未确认清除')
          seq += 1
          clearing = false
          state = { ...state, records: [], error: '', loading: false, clearing: false }
          emit()
          return true
        } catch (failure) {
          clearing = false
          state = { ...state, loading: false, clearing: false, error: failure?.message ?? '清除历史失败' }
          emit()
          return false
        }
      }
      return { load, clear, getSnapshot: () => ({ ...state }) }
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

.dpm-dock { display: flex; flex-direction: column; gap: 8px; flex: none; padding-top: 2px; min-width: 0; }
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
      runningRef.current = running && visible
      const focusedRef = useRef(focused)
      focusedRef.current = focused
      const audioOnRef = useRef(audioOn)
      audioOnRef.current = audioOn

      const maxWindowWidth = useCallback(() => {
        const grid = cardRef.current?.parentElement
        const width = grid?.getBoundingClientRect?.().width
        return Math.max(200, Math.floor(width > 0 ? width : MAX_WINDOW_WIDTH))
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
        const initial = normalizeWindowSize({ width: startWidth, height: rect.height }, width)
        if (!initial) return
        resizeRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          startWidth,
          startHeight: rect.height,
          maxWidth: width,
          last: initial,
          dirty: false
        }
        setResizing(true)
        onFocus?.(deviceId, false)
        try { event.currentTarget.focus?.({ preventScroll: true }) } catch {}
        try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch {}
      }, [deviceId, fullscreen, maxWindowWidth, onFocus])

      const moveResize = useCallback((event) => {
        const state = resizeRef.current
        if (!state || state.pointerId !== event.pointerId) return
        const dx = event.clientX - state.startX
        const dy = event.clientY - state.startY
        if (!state.dirty && dx === 0 && dy === 0) return
        const next = normalizeWindowSize({
          width: state.startWidth + dx,
          height: state.startHeight + dy
        }, state.maxWidth)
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
        const next = normalizeWindowSize({
          width: Math.min(rect.width, width) + dx,
          height: rect.height + dy
        }, width)
        if (next) onResizeWindow?.(deviceId, next, true)
      }, [deviceId, maxWindowWidth, onResetWindow, onResizeWindow])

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
          muted: !(focusedRef.current && audioOnRef.current)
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
        postEngine({ type: 'mute', muted: !(focused && audioOn) })
        if (focused && audioOn) {
          ensureAudioContext().then((context) => {
            if (context?.state === 'suspended') context.resume().catch(() => {})
          }).catch(() => {})
        }
      }, [focused, audioOn, ensureAudioContext, postEngine])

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

    function PhonePanel({ useTabInfo }) {
      const { tab } = useTabInfo()
      const { id: tabId, visible } = tab
      const tabSignal = tab.signal
      const [status, setStatus] = useState(null)
      const [sessions, setSessions] = useState([])
      const [activeId, setActiveId] = useState(null)
      const [runtimes, setRuntimes] = useState({})
      const [revisions, setRevisions] = useState({})
      const [fullscreenId, setFullscreenId] = useState(null)
      const [windowSizes, setWindowSizes] = useState(loadWindowSizes)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [platform, setPlatform] = useState(preferredPlatform)
      const [serial, setSerial] = useState(preferredSerialByPlatform[preferredPlatform] ?? '')
      const [audioOn, setAudioOn] = useState(true)
      const [audioRebuilding, setAudioRebuilding] = useState(false)
      const [quality, setQuality] = useState(1600)
      const [autoConnecting, setAutoConnecting] = useState(false)
      const [pairing, setPairing] = useState(false)
      const [pairAddress, setPairAddress] = useState('')
      const [pairCode, setPairCode] = useState('')
      const [pairNote, setPairNote] = useState('')
      const [pairConnect, setPairConnect] = useState('')
      const [iosAddressOpen, setIosAddressOpen] = useState(false)
      const [iosAddress, setIosAddress] = useState('')
      const [iosToolBusy, setIosToolBusy] = useState(false)
      const [historyRecords, setHistoryRecords] = useState([])
      const [historyEnabled, setHistoryEnabled] = useState(true)
      const [historyFilter, setHistoryFilter] = useState({ device: 'all', action: 'all', source: 'all', category: 'all', query: '' })
      const [historyLoading, setHistoryLoading] = useState(false)
      const [historyError, setHistoryError] = useState('')
      const [historyClearing, setHistoryClearing] = useState(false)

      const sessionsRef = useRef(sessions)
      sessionsRef.current = sessions
      const windowSizesRef = useRef(windowSizes)
      windowSizesRef.current = windowSizes
      const activeIdRef = useRef(null)
      const platformRef = useRef(platform)
      platformRef.current = platform
      const serialRef = useRef(serial)
      serialRef.current = serial
      const controllersRef = useRef(new Map())
      const connectingTargetsRef = useRef(new Set())
      const refreshSeqRef = useRef(0)
      const activationRef = useRef(null)
      const iosToolPending = useRef(false)
      const audioSharedRef = useRef({ context: null, modulePromise: null })
      const historyClientRef = useRef(null)
      if (historyClientRef.current === null) {
        historyClientRef.current = createHistoryController({
          onChange: (next) => {
            setHistoryRecords(next.records)
            setHistoryEnabled(next.enabled)
            setHistoryLoading(next.loading)
            setHistoryError(next.error)
            setHistoryClearing(next.clearing)
          }
        })
      }

      const post = useCallback(async (path, body) => {
        const response = await fetch(`${BASE}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {})
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error ?? `请求失败（${response.status}）`)
        return data
      }, [])

      /**
       * 所有设备共用同一个 AudioContext，worklet 模块只注册一次；
       * 每台设备各自创建 AudioWorkletNode 与 MessagePort，互不干扰。
       */
      const ensureAudioContext = useCallback(() => {
        try {
          const state = audioSharedRef.current
          if (!state.context && typeof AudioContext !== 'undefined') {
            state.context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
          }
          const context = state.context
          if (!context) return Promise.reject(new Error('当前环境不支持音频'))
          if (context.state === 'suspended') context.resume().catch(() => {})
          if (!state.modulePromise) {
            state.modulePromise = (async () => {
              let loaded = false
              if (!CUSTOM_HOST_SCHEME) {
                try {
                  await context.audioWorklet.addModule(WORKLET_URL)
                  loaded = true
                } catch {}
              }
              if (!loaded) {
                const response = await fetch(WORKLET_URL, { cache: 'no-store' })
                if (!response.ok) throw new Error(`音频模块加载失败（${response.status}）`)
                const source = await response.text()
                const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
                try {
                  await context.audioWorklet.addModule(blobUrl)
                } finally {
                  URL.revokeObjectURL(blobUrl)
                }
              }
            })()
            state.modulePromise.catch(() => { state.modulePromise = null })
          }
          return state.modulePromise.then(() => context)
        } catch (failure) {
          return Promise.reject(failure)
        }
      }, [])

      useEffect(() => () => {
        const state = audioSharedRef.current
        try { state.context?.close?.()?.catch?.(() => {}) } catch {}
        state.context = null
        state.modulePromise = null
      }, [])

      const pickSerialForPlatform = useCallback((allDevices, targetPlatform, currentSerial) => {
        const list = (allDevices ?? []).filter(
          (device) => (device.platform ?? 'android') === targetPlatform && device.state === 'device'
        )
        if (list.length === 0) return ''
        if (currentSerial && list.some((item) => item.serial === currentSerial)) return currentSerial
        const saved = preferredSerialByPlatform[targetPlatform]
        if (saved && list.some((item) => item.serial === saved)) return saved
        return list[0].serial
      }, [])

      const refresh = useCallback(async () => {
        const seq = ++refreshSeqRef.current
        try {
          const response = await fetch(`${BASE}/status`, { method: 'GET' })
          const data = await response.json()
          if (!response.ok) throw new Error(data.error ?? '状态读取失败')
          // 连接/断开操作已经更新过本地状态时，丢弃更早发出的状态响应，避免旧列表瞬间卸载新会话。
          if (seq !== refreshSeqRef.current) return
          setStatus(data)
          setAutoConnecting(Boolean(data.autoConnecting))
          const rawList = Array.isArray(data.sessions)
            ? data.sessions
            : (data.session?.state === 'running' ? [data.session] : [])
          const list = rawList
            .filter((item) => item && item.state !== 'idle')
            .map((item) => ({ ...item, deviceId: deviceKeyOf(item) }))
          setSessions(list)
          sessionsRef.current = list
          const ids = new Set(list.map((item) => item.deviceId))
          setRuntimes((prev) => {
            let changed = false
            const next = {}
            for (const key of Object.keys(prev)) {
              if (ids.has(key)) next[key] = prev[key]
              else changed = true
            }
            return changed ? next : prev
          })

          const currentId = activeIdRef.current
          const current = list.find((item) => item.deviceId === currentId)
          let nextId = currentId
          if (!current || current.state !== 'running') {
            const hostActive = list.find((item) => item.deviceId === data.activeId && item.state === 'running')
            nextId = hostActive?.deviceId
              ?? list.find((item) => item.state === 'running')?.deviceId
              ?? (current ? currentId : null)
          }
          if (nextId !== activeIdRef.current) {
            activeIdRef.current = nextId
            setActiveId(nextId)
            activationRef.current = nextId && data.activeId === nextId
              ? { id: nextId, promise: Promise.resolve(true) }
              : null
            setFullscreenId((prev) => (prev && prev !== nextId ? null : prev))
          } else if (nextId && data.activeId === nextId && !activationRef.current) {
            activationRef.current = { id: nextId, promise: Promise.resolve(true) }
          }
          if (!nextId) {
            activationRef.current = null
            setFullscreenId(null)
          }

          const allDevices = data.devices ?? []
          let activePlatform = platformRef.current
          if (!platformTouched) {
            const ready = allDevices.filter((device) => device.state === 'device')
            const currentReady = ready.some((device) => (device.platform ?? 'android') === activePlatform)
            if (!currentReady) {
              const other = activePlatform === 'android' ? 'ios' : 'android'
              if (ready.some((device) => (device.platform ?? 'android') === other)) {
                activePlatform = other
                preferredPlatform = other
                platformRef.current = other
                setPlatform(other)
              }
            }
          }
          setSerial((currentSerial) => pickSerialForPlatform(allDevices, activePlatform, currentSerial))
        } catch (failure) {
          if (seq === refreshSeqRef.current) setError(failure.message ?? '状态读取失败')
        }
      }, [pickSerialForPlatform])

      // 历史轮询读取与清除共用控制器内的请求序号：清除成功会使所有在途/更早的旧 GET 失效。
      const loadHistory = historyClientRef.current.load
      const clearHistory = historyClientRef.current.clear

      useEffect(() => {
        if (!visible) return undefined
        void loadHistory()
        const timer = setInterval(() => { void loadHistory() }, 5000)
        return () => clearInterval(timer)
      }, [loadHistory, visible])


      useEffect(() => {
        if (!visible) return undefined
        refresh()
        const timer = setInterval(refresh, 3000)
        return () => clearInterval(timer)
      }, [refresh, visible])

      useEffect(() => {
        if (notice.length === 0) return undefined
        const timer = setTimeout(() => setNotice(''), 3000)
        return () => clearTimeout(timer)
      }, [notice])

      useEffect(() => {
        iosToolPending.current = false
        setIosToolBusy(false)
      }, [activeId])

      const registerController = useCallback((deviceId, api) => {
        if (api === null) controllersRef.current.delete(deviceId)
        else controllersRef.current.set(deviceId, api)
      }, [])

      const updateRuntime = useCallback((deviceId, runtime) => {
        setRuntimes((prev) => {
          if (runtime === null) {
            if (!(deviceId in prev)) return prev
            const next = { ...prev }
            delete next[deviceId]
            return next
          }
          const previous = prev[deviceId]
          if (previous && Object.keys(runtime).every((key) => previous[key] === runtime[key])) return prev
          return { ...prev, [deviceId]: runtime }
        })
      }, [])

      /** 每台设备独立保存窗口尺寸；只更新这一台，不触发引擎/会话重建。 */
      const resizeWindow = useCallback((deviceId, next, commit = true) => {
        if (!deviceId) return
        const normalized = normalizeWindowSize(next)
        if (!normalized) return
        const previous = windowSizesRef.current[deviceId]
        if (sameWindowSize(previous, normalized)) {
          if (commit) saveWindowSizes(windowSizesRef.current)
          return
        }
        const nextSizes = { ...windowSizesRef.current, [deviceId]: normalized }
        windowSizesRef.current = nextSizes
        setWindowSizes(nextSizes)
        if (commit) saveWindowSizes(nextSizes)
      }, [])

      const resetWindow = useCallback((deviceId) => {
        if (!deviceId || !(deviceId in windowSizesRef.current)) return
        const nextSizes = { ...windowSizesRef.current }
        delete nextSizes[deviceId]
        windowSizesRef.current = nextSizes
        setWindowSizes(nextSizes)
        saveWindowSizes(nextSizes)
      }, [])

      const isFocused = useCallback((deviceId) => activeIdRef.current === deviceId, [])

      /**
       * 切换当前操作设备：只更新客户端焦点并通知宿主当前输入目标。
       * 不调用 connect/disconnect，也不改变任何视图的 key，因此其他设备和自身画面都不中断。
       */
      const focusDevice = useCallback((deviceId, arm = false) => {
        if (!deviceId) return Promise.resolve(false)
        const previousId = activeIdRef.current
        // 先让旧焦点设备收尾自己的按压；此时活动标记仍指向旧设备，释放指令只发给它。
        if (previousId && previousId !== deviceId) {
          controllersRef.current.get(previousId)?.releaseTouch?.()
        }
        activeIdRef.current = deviceId
        setActiveId((prev) => (prev === deviceId ? prev : deviceId))
        const pending = activationRef.current
        if (pending && pending.id === deviceId) {
          if (arm) setTimeout(() => controllersRef.current.get(deviceId)?.arm?.(), 0)
          return pending.promise
        }
        let request
        request = post('/activate', { deviceId })
          .then((data) => {
            if (activeIdRef.current === deviceId) {
              activationRef.current = { id: deviceId, promise: Promise.resolve(true) }
            }
            return Boolean(data?.activeId === deviceId || data?.session)
          })
          .catch((failure) => {
            if (activeIdRef.current === deviceId && activationRef.current?.promise === request) {
              activationRef.current = null
              setError(failure.message ?? '切换当前设备失败')
            }
            return false
          })
        activationRef.current = { id: deviceId, promise: request }
        if (arm) setTimeout(() => controllersRef.current.get(deviceId)?.arm?.(), 0)
        return request
      }, [post])

      const ensureActive = useCallback((deviceId) => {
        if (activeIdRef.current !== deviceId) return focusDevice(deviceId, false)
        const pending = activationRef.current
        if (pending && pending.id === deviceId) return pending.promise
        return focusDevice(deviceId, false)
      }, [focusDevice])

      const connectTarget = useCallback(async ({
        targetPlatform,
        targetSerial,
        maxSize,
        manualAddress,
        syncSelection = true
      }) => {
        if (!targetPlatform || !targetSerial) return null
        // 必须趁用户点击手势同步创建并唤醒 AudioContext，后续每台设备复用同一上下文。
        ensureAudioContext().catch(() => {})
        setBusy('正在连接…')
        setError('')
        setNotice('')
        // 正在连接的目标登记到 ref：同一设备的自动打开请求到达时不再重复发起连接。
        const flightKey = targetPlatform + ':' + targetSerial
        connectingTargetsRef.current.add(flightKey)
        try {
          const result = await post('/connect', {
            platform: targetPlatform,
            serial: targetSerial,
            maxSize,
            tabId,
            iosWirelessHost: manualAddress
          })
          if (tabSignal?.aborted || !result.session) return null
          const info = {
            ...result.session,
            state: 'running',
            deviceId: deviceKeyOf(result.session)
          }
          const finalId = info.deviceId
          const finalSerial = info.serial || targetSerial
          refreshSeqRef.current += 1
          setSessions((previous) => {
            const index = previous.findIndex((item) => item.deviceId === finalId)
            let next
            if (index >= 0) {
              next = previous.slice()
              next[index] = { ...previous[index], ...info, deviceId: finalId, state: 'running' }
            } else {
              next = [...previous, info]
            }
            sessionsRef.current = next
            return next
          })
          preferredPlatform = targetPlatform
          preferredSerialByPlatform[targetPlatform] = finalSerial
          if (syncSelection && targetPlatform === platformRef.current) setSerial(finalSerial)
          if (manualAddress) setIosAddressOpen(false)
          activeIdRef.current = finalId
          setActiveId(finalId)
          activationRef.current = { id: finalId, promise: Promise.resolve(true) }
          // 只重建/替换当前这次连接对应的设备视图；其他设备 key 不变，Worker 与视频流不中断。
          setRevisions((previous) => ({ ...previous, [finalId]: (previous[finalId] || 0) + 1 }))
          if (manualAddress) void refresh()
          return info
        } catch (failure) {
          setError(failure.message ?? '连接失败')
          return null
        } finally {
          connectingTargetsRef.current.delete(flightKey)
          setBusy('')
        }
      }, [ensureAudioContext, post, refresh, tabId, tabSignal])

      // 自动打开：消费 apply 层打开的请求，在已打开的手机页签内连接目标设备并选中它。
      useEffect(() => {
        if (!visible) return undefined
        let disposed = false
        const unsubscribe = subscribeAutoOpen((request) => {
          if (disposed || !request || !request.platform || !request.serial) return
          const existing = sessionsRef.current.find((item) => (item.platform === request.platform && item.serial === request.serial) || item.deviceId === request.deviceId)
          if (existing && existing.state === 'running') {
            preferredPlatform = request.platform
            preferredSerialByPlatform[request.platform] = request.serial
            platformRef.current = request.platform
            setPlatform(request.platform)
            setSerial(request.serial)
          if (activeIdRef.current !== existing.deviceId) void focusDevice(existing.deviceId, false)
          return
          }
          if (existing && existing.state === 'connecting') {
            preferredPlatform = request.platform
            preferredSerialByPlatform[request.platform] = request.serial
            platformRef.current = request.platform
            setPlatform(request.platform)
            setSerial(request.serial)
            return
          }
          if (connectingTargetsRef.current.has(request.platform + ':' + request.serial)) {
            // 同一设备已有进行中的连接请求：只同步选择，不重复 POST /connect。
            preferredPlatform = request.platform
            preferredSerialByPlatform[request.platform] = request.serial
            platformRef.current = request.platform
            setPlatform(request.platform)
            setSerial(request.serial)
            return
          }
          preferredPlatform = request.platform
          preferredSerialByPlatform[request.platform] = request.serial
          platformRef.current = request.platform
          setPlatform(request.platform)
          setSerial(request.serial)
          void connectTarget({
            targetPlatform: request.platform,
            targetSerial: request.serial,
            maxSize: quality,
            syncSelection: true
          }).catch(() => {})
        })
        return () => { disposed = true; unsubscribe?.() }
      }, [connectTarget, focusDevice, quality, visible])

      const activateNext = useCallback((deviceId) => {
        let request
        request = post('/activate', { deviceId })
          .then(() => {
            if (activeIdRef.current === deviceId) activationRef.current = { id: deviceId, promise: Promise.resolve(true) }
            return true
          })
          .catch(() => {
            if (activeIdRef.current === deviceId && activationRef.current?.promise === request) activationRef.current = null
            return false
          })
        activationRef.current = { id: deviceId, promise: request }
      }, [post])

      const disconnectDevice = useCallback(async (deviceId) => {
        if (!deviceId) return false
        refreshSeqRef.current += 1
        setBusy('正在断开…')
        setError('')
        try {
          await post('/disconnect', { deviceId, tabId })
          const remaining = sessionsRef.current.filter((item) => item.deviceId !== deviceId)
          sessionsRef.current = remaining
          setSessions(remaining)
          controllersRef.current.delete(deviceId)
          setRuntimes((prev) => {
            if (!(deviceId in prev)) return prev
            const next = { ...prev }
            delete next[deviceId]
            return next
          })
          setFullscreenId((prev) => (prev === deviceId ? null : prev))
          if (activeIdRef.current === deviceId) {
            const next = remaining.find((item) => item.state === 'running')?.deviceId ?? null
            activeIdRef.current = next
            setActiveId(next)
            activationRef.current = null
            if (next) activateNext(next)
          }
          await refresh()
          return true
        } catch (failure) {
          setError(failure.message ?? '断开失败')
          return false
        } finally {
          setBusy('')
        }
      }, [activateNext, post, refresh, tabId])

      const reconnectActive = useCallback(async (size) => {
        const current = sessionsRef.current.find((item) => item.deviceId === activeIdRef.current)
        if (!current || current.state !== 'running') return null
        return connectTarget({
          targetPlatform: current.platform,
          targetSerial: current.serial,
          maxSize: size ?? quality,
          syncSelection: false
        })
      }, [connectTarget, quality])

      const exitFullscreen = useCallback(() => {
        const id = activeIdRef.current
        setFullscreenId(null)
        if (id) controllersRef.current.get(id)?.exitFullscreenDom?.()
        try {
          if (document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {})
        } catch {}
      }, [])

      const enterFullscreen = useCallback((deviceId) => {
        if (!deviceId) return
        setFullscreenId(deviceId)
        controllersRef.current.get(deviceId)?.enterFullscreen?.()
      }, [])

      useEffect(() => {
        if (!fullscreenId) return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          exitFullscreen()
        }
        const onChange = () => {
          if (!document.fullscreenElement) setFullscreenId(null)
        }
        window.addEventListener('keydown', onKey, true)
        document.addEventListener('fullscreenchange', onChange)
        return () => {
          window.removeEventListener('keydown', onKey, true)
          document.removeEventListener('fullscreenchange', onChange)
        }
      }, [fullscreenId, exitFullscreen])

      const togglePairing = useCallback(() => {
        setPairing((value) => !value)
        setPairNote('')
        setPairConnect('')
        setError('')
      }, [])

      const closePairing = useCallback(() => {
        setPairing(false)
        setPairAddress('')
        setPairCode('')
        setPairNote('')
        setPairConnect('')
      }, [])

      const pairDevice = useCallback(async () => {
        const address = pairAddress.trim()
        const code = pairCode.trim()
        if (!address || code.length !== 6) return
        setBusy('正在配对…')
        setError('')
        setPairNote('')
        try {
          const result = await post('/adb/pair', { address, code })
          if (result.address) {
            setPairing(false)
            setPairAddress('')
            setPairCode('')
            setPairNote('')
            setPairConnect('')
            preferredSerialByPlatform.android = result.address
            setSerial(result.address)
            await refresh()
            setNotice(`已配对并连上：${result.address}`)
          } else {
            setPairCode('')
            setPairConnect('')
            setPairNote(result.error ?? '配对成功。把无线调试页面上的 IP:端口 填到下面，点连接。')
          }
        } catch (failure) {
          setError(failure.message ?? '配对失败')
        } finally {
          setBusy('')
        }
      }, [pairAddress, pairCode, post, refresh])

      const connectPairAddress = useCallback(async () => {
        const address = pairConnect.trim()
        if (!address) return
        setBusy('正在连接…')
        setError('')
        try {
          await post('/adb/connect', { address })
          setPairing(false)
          setPairNote('')
          setPairConnect('')
          preferredSerialByPlatform.android = address
          setSerial(address)
          await refresh()
          setNotice(`已连上：${address}`)
        } catch (failure) {
          setError(failure.message ?? '连接失败')
        } finally {
          setBusy('')
        }
      }, [pairConnect, post, refresh])

      const selectedSession = sessions.find((item) => item.platform === platform && item.serial === serial)
      const selectedRunning = selectedSession && (selectedSession.state === 'running' || selectedSession.state === 'connecting')
        ? selectedSession
        : null
      const selectedRecovering = selectedSession?.state === 'recovering' ? selectedSession : null
      const autoConnectingSelected = Boolean(selectedRecovering || (autoConnecting && !selectedSession))

      // 转无线：默认操作当前获得焦点的已连接设备；没有活动设备时操作下拉框选中的设备。
      const toWireless = useCallback(async () => {
        const active = sessionsRef.current.find((item) => item.deviceId === activeIdRef.current && item.state === 'running')
        const targetPlatform = active?.platform ?? platformRef.current
        const targetSerial = active?.serial ?? serialRef.current
        if (!targetSerial || targetSerial.includes(':') || busy) return
        const wasRunning = Boolean(active)
        let usbSessionReplaced = false
        setBusy(targetPlatform === 'ios' ? '正在配对并验证无线地址，请勿拔线…' : '正在切到无线…')
        setError('')
        setNotice('')
        try {
          if (wasRunning && targetPlatform !== 'ios') {
            const stopped = await disconnectDevice(active.deviceId)
            if (!stopped || sessionsRef.current.some((item) => item.deviceId === active.deviceId)) return
            usbSessionReplaced = true
            setBusy('正在切到无线…')
          }
          const result = await post('/adb/tcpip', { platform: targetPlatform, serial: targetSerial })
          if (targetPlatform === 'ios') {
            setNotice(result.directReady
              ? '无线地址已验证：拔掉数据线后，选中 iPhone (Wi-Fi) 再点「连接」'
              : `USB 配对完成，但无线隧道未验证：${result.wirelessError || '未取得可验证的无线地址'}。请保留 USB，或用「手填地址」试连。`)
            await refresh()
            return
          }
          preferredSerialByPlatform.android = result.address
          if (targetPlatform === platformRef.current) setSerial(result.address)
          if (wasRunning) {
            setBusy('正在连接无线…')
            const info = await connectTarget({
              targetPlatform: 'android',
              targetSerial: result.address,
              maxSize: quality,
              syncSelection: true
            })
            if (info) setNotice(`已切到无线：${result.address}，可以拔掉数据线`)
          } else {
            setNotice('已配置无线连接，可以拔掉数据线后点「连接」')
          }
          await refresh()
        } catch (failure) {
          setError(failure.message ?? '切换无线失败')
          if (wasRunning && (targetPlatform !== 'ios' || usbSessionReplaced)) {
            // 该设备会话已在上面单独断开；其余设备保持原样，仅刷新发现列表。
          }
          await refresh()
        } finally {
          setBusy('')
        }
      }, [busy, connectTarget, disconnectDevice, post, quality, refresh])

      const androidWireless = platform === 'android' ? (status?.devices ?? []).filter(
        (device) => (device.platform ?? 'android') === 'android' && device.serial.includes(':')
      ) : []
      const activeSession = sessions.find((item) => item.deviceId === activeId)
      const dropTargetSession = [activeSession, selectedSession].find(
        (item) => item && (item.state === 'running' || item.state === 'recovering') && String(item.serial || '').includes(':')
      )
      const wirelessAddress = dropTargetSession?.serial
        || (platform === 'ios'
          ? (serial.startsWith('wifi:') ? serial : '')
          : (androidWireless.some((device) => device.serial === serial) ? serial : androidWireless[0]?.serial))
      const wirelessPlatform = dropTargetSession?.platform || platform

      const dropWireless = useCallback(async () => {
        if (!wirelessAddress || busy) return
        setBusy('正在断开…')
        setError('')
        setNotice('')
        try {
          await post('/adb/disconnect', { platform: wirelessPlatform, address: wirelessAddress })
          refreshSeqRef.current += 1
          const removed = sessionsRef.current.filter(
            (item) => item.platform === wirelessPlatform && item.serial === wirelessAddress
          )
          const remaining = sessionsRef.current.filter(
            (item) => !(item.platform === wirelessPlatform && item.serial === wirelessAddress)
          )
          for (const item of removed) {
            controllersRef.current.delete(item.deviceId)
            if (item.deviceId === activeIdRef.current) {
              const next = remaining.find((entry) => entry.state === 'running')?.deviceId ?? null
              activeIdRef.current = next
              setActiveId(next)
              if (next) activateNext(next)
              else activationRef.current = null
            }
          }
          if (removed.length > 0) {
            sessionsRef.current = remaining
            setSessions(remaining)
            setRuntimes((prev) => {
              const next = { ...prev }
              for (const item of removed) delete next[item.deviceId]
              return next
            })
            setFullscreenId((prev) => (removed.some((item) => item.deviceId === prev) ? null : prev))
          }
          setNotice('已断开无线连接')
          await refresh()
        } catch (failure) {
          setError(failure.message ?? '断开无线失败')
        } finally {
          setBusy('')
        }
      }, [activateNext, busy, post, refresh, wirelessAddress, wirelessPlatform])

      const activeRuntime = activeId ? runtimes[activeId] ?? null : null
      const activePlatform = activeRuntime?.platform || activeSession?.platform || platform
      const activeRunning = Boolean(activeSession && activeSession.state === 'running' && activeRuntime?.running !== false)
      const activeAudio = activeRuntime?.audio ?? activeSession?.audio
      const activeRotation = activeRuntime?.rotation ?? activeSession?.rotation ?? 0

      const activeController = () => (activeIdRef.current ? controllersRef.current.get(activeIdRef.current) : null)

      const sendActive = (message) => {
        if (!activeIdRef.current) return Promise.resolve()
        if (message.kind === 'fullscreen') {
          enterFullscreen(activeIdRef.current)
          return Promise.resolve()
        }
        const controller = activeController()
        if (!controller) return Promise.resolve()
        if (activePlatform === 'ios' && ['app-switcher', 'rotate'].includes(message.kind)) {
          if (iosToolPending.current) return Promise.resolve()
          iosToolPending.current = true
          setIosToolBusy(true)
          return Promise.resolve(controller.send(message)).finally(() => {
            iosToolPending.current = false
            setIosToolBusy(false)
          })
        }
        return Promise.resolve(controller.send(message))
      }

      const rebuildActiveAudio = async () => {
        if (!activeRunning || audioRebuilding || !activeIdRef.current) return
        setAudioRebuilding(true)
        try {
          await activeController()?.rebuildAudio?.()
        } finally {
          setAudioRebuilding(false)
        }
      }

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

      const switchPlatform = (next) => {
        if (busy || next === platform) return
        platformTouched = true
        preferredPlatform = next
        platformRef.current = next
        setPlatform(next)
        setPairing(false)
        setIosAddressOpen(false)
        setError('')
        setSerial(pickSerialForPlatform(status?.devices ?? [], next, ''))
      }

      const connectSelected = () => {
        const targetPlatform = platformRef.current
        const targetSerial = serialRef.current
        if (!targetSerial) return
        void connectTarget({ targetPlatform, targetSerial, syncSelection: true })
      }

      const hasSizedCards = sessions.some((item) =>
        item.state === 'running' && Boolean(windowSizes[item.deviceId]))

      const cards = sessions.map((item) => {
        if (item.state === 'running') {
          const id = item.deviceId
          return h(DeviceViewport, {
            key: `${id}:${revisions[id] || 0}`,
            deviceId: id,
            session: item,
            focused: activeId === id,
            isFocused,
            visible,
            tabId,
            audioOn,
            ensureAudioContext,
            onFocus: focusDevice,
            ensureActive,
            onRuntime: updateRuntime,
            onDisconnect: disconnectDevice,
            register: registerController,
            fullscreen: fullscreenId === id,
            onExitFullscreen: exitFullscreen,
            windowSize: windowSizes[id] ?? null,
            onResizeWindow: resizeWindow,
            onResetWindow: resetWindow
          })
        }
        return h(SessionPlaceholder, {
          key: `${item.deviceId}:placeholder`,
          session: item,
          onDisconnect: disconnectDevice,
          busy
        })
      })

      return h('div', { className: 'dpm-panel', 'data-session-count': sessions.length, 'data-active-device': activeId || '' }, [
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
                onClick: () => activeController()?.reset?.()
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
        iosOffline
          ? h('div', { key: 'offline', className: 'dpm-banner dpm-note' },
              '无线地址暂时不可达。可以手填手机当前的 IP，或插线再点「转无线」。')
          : null,
        notice.length > 0 ? h('div', { key: 'notice', className: 'dpm-banner dpm-note' }, notice) : null,
        busy.length > 0 && runningCount > 0 ? h('div', { key: 'busy', className: 'dpm-banner dpm-note' }, busy) : null,
        error.length > 0 ? h('div', { key: 'err', className: 'dpm-banner dpm-error' }, error) : null,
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
          ? h('div', {
              key: 'grid',
              className: sessions.length === 1
                ? 'dpm-grid dpm-grid--single'
                : `dpm-grid dpm-grid--multi${hasSizedCards ? ' dpm-grid--multi--resizable' : ''}`
            }, cards)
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
        h('div', { key: 'dock', className: 'dpm-dock' }, [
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
        h(PhoneHistory, {
          key: 'history',
          records: historyRecords,
          filter: historyFilter,
          onFilter: (next) => setHistoryFilter((prev) => ({ ...prev, ...next })),
          loading: historyLoading,
          error: historyError,
          enabled: historyEnabled,
          onRefresh: loadHistory,
          clearing: historyClearing,
          onClear: clearHistory
        })
      ])
    }
    /**
     * 底部操作历史页：时间、操作设备、操作动作，支持按设备/操作类型筛选与文本搜索。
     * 顶部拖拽手柄调列表高度（上下键/Home/End，双击折叠/展开）；标题栏可折叠到底部；
     * 清除需内联二次确认，由父级控制器串行化 DELETE 与轮询，成功后计数归零并保留筛选条件。
     */
    function PhoneHistory({ records, filter, onFilter, loading, error, enabled, clearing, onRefresh, onClear }) {
      const safeRecords = Array.isArray(records) ? records : []
      const list = filterHistory(safeRecords, filter)
      const devices = Array.from(new Map(safeRecords.map((record) => [record.device?.deviceId || '', record.device || null]).filter(([id]) => id)).values())
      const actions = Array.from(new Set(safeRecords.map((record) => record.action).filter(Boolean)))
      const [historyPanel, setHistoryPanel] = useState(loadHistoryPanelState)
      const [historyDragging, setHistoryDragging] = useState(false)
      const [clearConfirming, setClearConfirming] = useState(false)
      const [historyMaxHeight, setHistoryMaxHeight] = useState(HISTORY_HEIGHT_MAX)
      const sectionRef = useRef(null)
      const stopHistoryDragRef = useRef(null)
      const historyPanelRef = useRef(historyPanel)
      historyPanelRef.current = historyPanel
      const maxHeightRef = useRef(historyMaxHeight)
      maxHeightRef.current = historyMaxHeight
      const collapsed = historyPanel.collapsed
      const effectiveHeight = clampHistoryHeight(historyPanel.height, historyMaxHeight)
      const heightRef = useRef(effectiveHeight)
      heightRef.current = effectiveHeight

      const applyHistoryPanel = useCallback((patch, persist = true) => {
        const base = historyPanelRef.current
        const next = normalizeHistoryPanelState({ ...base, ...(typeof patch === 'function' ? patch(base) : patch) })
        historyPanelRef.current = next
        setHistoryPanel(next)
        if (persist) saveHistoryPanelState(next)
      }, [])

      const toggleCollapsed = useCallback((force) => {
        applyHistoryPanel({ collapsed: typeof force === 'boolean' ? force : !historyPanelRef.current.collapsed })
      }, [applyHistoryPanel])

      // 按面板可视高度重算列表可用上限；只限制实际显示，不覆盖用户持久化的偏好高度。
      useEffect(() => {
        const measure = () => {
          let panelHeight = 0
          try {
            const panel = sectionRef.current?.closest?.('.dpm-panel') ?? null
            panelHeight = Number(panel?.clientHeight) || 0
          } catch {}
          const next = historyHeightBounds(panelHeight).max
          setHistoryMaxHeight((prev) => (prev === next ? prev : next))
        }
        measure()
        let observer = null
        try { window.addEventListener?.('resize', measure) } catch {}
        try {
          const panel = sectionRef.current?.closest?.('.dpm-panel') ?? null
          if (panel && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(measure)
            observer.observe(panel)
          }
        } catch {}
        return () => {
          try { window.removeEventListener?.('resize', measure) } catch {}
          try { observer?.disconnect?.() } catch {}
        }
      }, [])

      useEffect(() => {
        if (safeRecords.length === 0) setClearConfirming(false)
      }, [safeRecords.length])

      useEffect(() => () => {
        try { stopHistoryDragRef.current?.() } catch {}
      }, [])

      const handleGripKeyDown = (event) => {
        const key = event.key
        if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'PageUp' || key === 'PageDown' || key === 'Home' || key === 'End') {
          try { event.preventDefault() } catch {}
          applyHistoryPanel({ height: stepHistoryHeight(heightRef.current, key, maxHeightRef.current), collapsed: false })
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
        const previousUserSelect = typeof document !== 'undefined' && document.body?.style ? document.body.style.userSelect : ''
        try { event.preventDefault?.() } catch {}
        try { target?.setPointerCapture?.(pointerId) } catch {}
        try { if (typeof document !== 'undefined' && document.body?.style) document.body.style.userSelect = 'none' } catch {}
        stopHistoryDragRef.current?.()
        setHistoryDragging(true)
        const samePointer = (pointerEvent) => pointerId === undefined || pointerEvent?.pointerId === undefined || pointerEvent.pointerId === pointerId
        let cleanup = () => {}
        const move = (moveEvent) => {
          if (!samePointer(moveEvent)) return
          try { moveEvent.preventDefault?.() } catch {}
          const next = resizeHistoryHeight(startHeight, startY, moveEvent.clientY, maxHeightRef.current)
          heightRef.current = next
          applyHistoryPanel({ height: next, collapsed: false }, false)
        }
        const finish = (upEvent) => {
          if (upEvent && !samePointer(upEvent)) return
          const endY = Number(upEvent?.clientY)
          const next = Number.isFinite(endY)
            ? resizeHistoryHeight(startHeight, startY, endY, maxHeightRef.current)
            : heightRef.current
          cleanup()
          heightRef.current = next
          applyHistoryPanel({ height: next, collapsed: false })
        }
        const cancel = () => {
          cleanup()
          heightRef.current = startHeight
          applyHistoryPanel({ height: startHeight, collapsed: false })
        }
        cleanup = () => {
          try { window.removeEventListener?.('pointermove', move) } catch {}
          try { window.removeEventListener?.('pointerup', finish) } catch {}
          try { window.removeEventListener?.('pointercancel', cancel) } catch {}
          try { target?.releasePointerCapture?.(pointerId) } catch {}
          try { if (typeof document !== 'undefined' && document.body?.style) document.body.style.userSelect = previousUserSelect } catch {}
          setHistoryDragging(false)
          if (stopHistoryDragRef.current === cleanup) stopHistoryDragRef.current = null
        }
        stopHistoryDragRef.current = cleanup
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
          h('div', { key: 'actions', className: 'dpm-history__actions' }, [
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
          ])
        ]),
        clearConfirming ? h('div', {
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
        h('div', { key: 'filters', className: 'dpm-history__filters' }, [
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
          h('input', {
            key: 'query', className: 'dpm-field dpm-field--compact', type: 'search', placeholder: '搜索动作、设备、命令摘要或错误码…', 'aria-label': '搜索操作历史',
            value: filter.query, onChange: (event) => onFilter({ query: event.target.value })
          })
        ]),
        error ? h('div', { key: 'error', className: 'dpm-banner dpm-warn' }, error) : null,
        !enabled ? h('div', { key: 'off', className: 'dpm-history__empty' }, '历史记录已在设置中关闭') : null,
        enabled && list.length === 0 ? h('div', { key: 'empty', className: 'dpm-history__empty' }, loading ? '正在读取操作历史…' : '暂无匹配的操作历史') : null,
        list.length > 0 ? h('ul', { key: 'list', className: 'dpm-history__list', style: { height: `${effectiveHeight}px` } }, list.map((record) => h('li', {
          key: record.id || `${record.time}:${record.action}`,
          className: 'dpm-history__row',
          'data-action': record.action,
          'data-device-id': record.device?.deviceId || '',
          title: historySummaryOf(record)
        }, [
          h('span', { key: 'time', className: 'dpm-history__time' }, formatHistoryTime(record.time)),
          h('span', { key: 'action', className: 'dpm-history__action' }, [
            h('span', { key: 'source', className: `dpm-history__badge dpm-history__badge--${record.source || 'plugin'}` }, sourceLabelOf(record.source)),
            record.category && record.category !== 'operation' ? h('span', { key: 'category', className: `dpm-history__badge dpm-history__badge--${record.category}` }, categoryLabelOf(record.category)) : null,
            h('span', { key: 'label', className: 'dpm-history__label' }, actionLabelOf(record.action)),
            record.pending ? h('span', { key: 'pending', className: 'dpm-history__badge' }, '后台运行中') : null,
            record.summary ? h('span', { key: 'summary', className: 'dpm-history__summary' }, `· ${record.summary}`) : null
          ]),
          h('span', { key: 'device', className: 'dpm-history__device' }, record.device?.displayName || record.device?.model || record.device?.serial || '—')
        ]))) : null
      ])
    }

    const PLUGIN_CONFIG_KEY = 'easy-control-phone'

    /**
     * 已安装插件详情页配置区（plugins.bundle.config）：仅显示“操作手机时自动打开侧栏并投屏”开关。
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
          if (accepted) autoOpenEnabledRef.current = next === true
        } catch (failure) {
          setMessage(failure?.message ?? '保存失败')
        } finally {
          setSaving(false)
        }
      }
      return h('section', { className: 'dpm-settings', 'aria-label': '易控设置' }, [
        h('div', { key: 'head', className: 'dpm-settings__head' }, '易控 · 手机页签设置'),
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
      ctx.effect(() => mountStyles(), 'easy-control-phone: styles')

      // 手机页签跟随到新会话；关闭时按 tabId 只清理该面板建立的设备会话。
      ctx.inject(['sidebarRight'], (owner) => {
        const right = owner.get('sidebarRight')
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
                return
              }
              if (event && event.type === 'ready') {
                autoOpenEnabledRef.current = event.settings?.autoOpenScreenOnAction === true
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
          const body = tab?.id ? JSON.stringify({ tabId: tab.id }) : '{}'
          fetch(`${BASE}/disconnect`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
            keepalive: true
          }).catch(() => {})
          })
        }, 'easy-control-phone: close handler')
      })

      ctx.inject(['sidebarRightTabs'], (owner) => {
        const tabs = owner.get('sidebarRightTabs')
        const title = () => '手机'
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
        owner.slots.inject('sidebar.right.pane.tab', () => register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          inject: () => ({})
        }, PhonePanel))
      })

      // 已安装插件详情页：注册本包的配置入口（key 为包名）；设置页不再注册“易控”分区。
      // 表单通过 DSH configForms 注入（可读写 volatile Config），仅本开关写回 autoOpenScreenOnAction。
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
    }

    exports.apply = apply
    exports.__test = {
      filterHistory, shouldAutoOpenForEvent, actionLabelOf, sourceLabelOf, categoryLabelOf, formatHistoryTime, historySummaryOf, manualControlSummary, manualGestureSummary,
      HISTORY_PANEL_KEY, HISTORY_HEIGHT_MIN, HISTORY_HEIGHT_MAX, HISTORY_HEIGHT_DEFAULT,
      clampHistoryHeight, historyHeightBounds, resizeHistoryHeight, stepHistoryHeight,
      normalizeHistoryPanelState, loadHistoryPanelState, saveHistoryPanelState, createHistoryController
    }
    exports.inject = ['slots', 'sidebarRightTabs', 'sidebarRight']
    return module.exports
  }
})
