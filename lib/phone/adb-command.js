// 操作历史的命令行解析与脱敏摘要：纯 Node ESM、无第三方依赖。
// 覆盖 DSH 工具里直接运行的 adb 命令，以及插件内置 adb 实际执行的低层命令。
// 只保留可定位操作的信息（子命令、设备、坐标、按键、选项）；输入文本只记字符数，文件路径只留文件名。

export const ADB_SUMMARY_MAX = 240
const SHELL_TOOLS = new Map([
  ['pwsh', 'command'],
  ['bash', 'command'],
  ['terminal_send', 'text'],
])

/** 把一条 shell/PowerShell 命令拆成按 ; && || | 换行 & 分隔的 token 列表。保留引号内的空白与操作符。 */
export function tokenizeCommand(command) {
  const segments = []
  let tokens = []
  let token = ''
  let hasToken = false
  let quote = null
  const text = String(command ?? '')
  const pushToken = () => {
    if (!hasToken) return
    tokens.push(token)
    token = ''
    hasToken = false
  }
  const pushSegment = () => {
    pushToken()
    if (tokens.length > 0) {
      segments.push(tokens)
      tokens = []
    }
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) { quote = null; continue }
      if (ch === '`' && quote === '"' && i + 1 < text.length) { token += text[i + 1]; i += 1; continue }
      if (ch === '\\' && quote === '"' && i + 1 < text.length && (text[i + 1] === '"' || text[i + 1] === '\\')) { token += text[i + 1]; i += 1; continue }
      token += ch
      continue
    }
    if (ch === "'" || ch === '"') { quote = ch; hasToken = true; continue }
    if (ch === '`' && i + 1 < text.length) { token += text[i + 1]; i += 1; hasToken = true; continue }
    if (ch === '\\' && i + 1 < text.length && (text[i + 1] === '\n' || text[i + 1] === '\r')) {
      i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 2 : 1
      continue
    }
    if (ch === '#' && !hasToken) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i += 1
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1
      pushSegment()
      continue
    }
    if (ch === ' ' || ch === '\t') { pushToken(); continue }
    if (ch === ';') { pushSegment(); continue }
    if (ch === '|') {
      if (text[i + 1] === '|') i += 1
      pushSegment()
      continue
    }
    if (ch === '&') {
      if (text[i + 1] === '&') { pushSegment(); i += 1; continue }
      // PowerShell 调用操作符：位于段首且尚未产生 token 时保留为 token；位于命令后时是后台分隔符。
      if (!hasToken && tokens.length === 0) { token = '&'; hasToken = true; continue }
      pushSegment()
      continue
    }
    token += ch
    hasToken = true
  }
  pushSegment()
  return segments
}

function baseNameOf(value) {
  const text = String(value ?? '').replace(/[\\/]+$/, '')
  const parts = text.split(/[\\/]/)
  return parts[parts.length - 1] || text
}

function looksLikeUrl(token) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(token)
}

function looksLikePath(token) {
  if (!token || typeof token !== 'string') return false
  if (looksLikeUrl(token)) return false
  if (token.includes('\\')) return true
  if (/^[A-Za-z]:\//.test(token)) return true
  if (token.startsWith('/') || token.startsWith('./') || token.startsWith('../') || token.startsWith('~/')) return true
  if (token.includes('/')) {
    // Android 组件名 com.pkg/.MainActivity 不是文件路径。
    if (/^[A-Za-z0-9_$.]+\/\.?[A-Za-z0-9_$]+$/.test(token) && token.includes('.')) return false
    return true
  }
  return false
}

function redactPath(token) {
  if (looksLikeUrl(token)) return '<链接>'
  if (looksLikePath(token)) return baseNameOf(token) || '<文件>'
  return token
}

function clip(text, max = ADB_SUMMARY_MAX) {
  const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? oneLine.slice(0, max - 1) + '…' : oneLine
}

function skipRedirections(tokens) {
  const out = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (/^\d*>>?/.test(token) || ['<', '<<', '<<<', '>&', '<&', '>|', '&>'].includes(token)) {
      if (['>', '>>', '<', '<<', '>|', '&>'].includes(token) && i + 1 < tokens.length) i += 1
      continue
    }
    if (token === '&' && out.length > 0) continue
    out.push(token)
  }
  return out
}

function redactInputText(tokens) {
  // input text 之后的所有参数都是文本（adb 用 %s 表示空格）；只保留长度。
  const idx = tokens.findIndex((item) => String(item).toLowerCase() === 'text')
  if (idx < 0) return { tokens, redacted: false }
  const rest = tokens.slice(idx + 1).join(' ')
  return { tokens: [...tokens.slice(0, idx + 1), '<文本 ' + Array.from(rest).length + ' 字符>'], redacted: true }
}

function sanitizeShellInner(innerTokens) {
  const tokens = innerTokens.slice()
  if (tokens.length === 0) return tokens
  const head = String(tokens[0]).toLowerCase()
  if (head === 'input') {
    const sub = String(tokens[1] ?? '').toLowerCase()
    if (sub === 'text') return redactInputText(tokens).tokens
    return tokens.map((item, index) => index >= 2 ? redactPath(item) : item)
  }
  if (head === 'settings') {
    const sub = String(tokens[1] ?? '').toLowerCase()
    if ((sub === 'put' || sub === 'delete') && tokens.length > 4) {
      const value = tokens.slice(4).join(' ')
      return [...tokens.slice(0, 4), '<值 ' + Array.from(value).length + ' 字符>']
    }
    return tokens.map((item, index) => index >= 2 ? redactPath(item) : item)
  }
  return tokens.map((item, index) => index === 0 ? item : redactPath(item))
}

function shellInnerFromArgs(rest) {
  // adb shell 的正常调用每个参数是一个 token；有时插件会把整条命令作为单个参数传入，需要再拆分。
  let tokens = rest.slice()
  if (tokens.length === 1 && /\s|[;&|]/.test(tokens[0])) {
    const split = tokenizeCommand(tokens[0])
    if (split.length === 1) tokens = split[0]
  }
  return tokens
}

function shellCategory(innerTokens) {
  if (innerTokens.length === 0) return 'operation'
  const head = String(innerTokens[0]).toLowerCase()
  const second = String(innerTokens[1] ?? '').toLowerCase()
  if (['getprop', 'dumpsys', 'pidof', 'ps', 'cat', 'ls', 'stat', 'wc', 'df', 'id', 'uname', 'uptime', 'which', 'echo', 'printf', 'logcat', 'top'].includes(head)) return 'readonly'
  if (head === 'wm') return ['size', 'density'].includes(second) && innerTokens.length <= 2 ? 'readonly' : 'operation'
  if (head === 'settings') return ['get', 'list'].includes(second) ? 'readonly' : 'operation'
  if (head === 'pm') return ['list', 'path', 'dump'].includes(second) ? 'readonly' : 'operation'
  if (head === 'am') return ['get-current-user', 'get-stack-info', 'get-running-user'].includes(second) ? 'readonly' : 'operation'
  if (head === 'input') return 'operation'
  return 'operation'
}

const TOP_READONLY = new Set(['devices', 'version', '--version', 'get-state', 'get-serialno', 'get-devpath', 'features', 'help', 'logcat', 'bugreport'])
const TOP_CONNECTION = new Set([
  'start-server', 'kill-server', 'connect', 'disconnect', 'pair', 'unpair', 'usb', 'mdns', 'tcpip',
  'reverse', 'forward', 'reconnect', 'root', 'unroot', 'wait-for-device', 'wait-for-disconnect',
  'wait-for-any-device', 'wait-for-usb-device', 'wait-for-local-device', 'attach', 'detach'
])

function parseGlobalOptions(args) {
  let serial = ''
  let index = 0
  const globals = []
  while (index < args.length) {
    const token = args[index]
    if (token === '-s' && index + 1 < args.length) {
      serial = args[index + 1]
      globals.push('-s', serial)
      index += 2
      continue
    }
    if (['-d', '-e'].includes(token)) { globals.push(token); index += 1; continue }
    if (['-H', '-P', '-L', '-t', '--one-device'].includes(token) && index + 1 < args.length) {
      // 主机/端口/传输 ID 不是操作参数，但保留 -t 便于定位；其余只保留开关，避免泄露主机信息。
      if (token === '-t') globals.push(token, args[index + 1])
      index += 2
      continue
    }
    if (token === '-a') { globals.push(token); index += 1; continue }
    break
  }
  return { serial, globals, rest: args.slice(index) }
}

/**
 * 摘要并分类一条 adb 参数列表（不含可执行文件名）。
 * @param {string[]} rawArgs
 * @returns {{summary:string, category:'readonly'|'connection'|'operation', serial:string, subcommand:string}}
 */
export function summarizeAdbArgs(rawArgs) {
  const input = Array.isArray(rawArgs) ? rawArgs.map((item) => String(item ?? '')) : []
  const { serial, globals, rest } = parseGlobalOptions(input)
  const subcommand = String(rest[0] ?? '').toLowerCase()
  const args = rest.slice(1)
  let category = 'operation'
  let outTokens
  if (!subcommand) {
    category = 'readonly'
    outTokens = []
  } else if (subcommand === 'shell' || subcommand === 'exec-out') {
    const innerRaw = shellInnerFromArgs(args)
    const inner = sanitizeShellInner(innerRaw)
    category = shellCategory(innerRaw)
    outTokens = [subcommand, ...inner]
  } else if (TOP_READONLY.has(subcommand)) {
    category = 'readonly'
    outTokens = [subcommand, ...args.map(redactPath)]
  } else if (TOP_CONNECTION.has(subcommand)) {
    category = 'connection'
    outTokens = [subcommand, ...args.map(redactPath)]
  } else if (['push', 'pull', 'install', 'install-multiple', 'install-multi-package', 'restore', 'sideload', 'backup'].includes(subcommand)) {
    outTokens = [subcommand, ...args.map(redactPath)]
  } else {
    outTokens = [subcommand, ...args.map(redactPath)]
  }
  const summary = clip(['adb', ...globals, ...outTokens].join(' '))
  return { summary, category, serial, subcommand }
}

function unwrapPrefix(tokens) {
  let list = tokens.slice()
  while (list.length > 0) {
    const first = String(list[0]).toLowerCase()
    if (first === '&' || first === '.') { list = list.slice(1); continue }
    if (first === 'sudo') { list = list.slice(1); while (list[0]?.startsWith('-')) { const opt = list.shift(); if (opt === '-u' || opt === '-g') list.shift() } continue }
    if (first === 'env') { list = list.slice(1); while (list[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[0])) list.shift(); continue }
    if (['command', 'nohup', 'time', 'exec'].includes(first)) { list = list.slice(1); continue }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(list[0]) || /^\$env:[^=]+=/i.test(list[0])) { list = list.slice(1); continue }
    break
  }
  return list
}

function parseInvocationsFromTokens(segments, depth) {
  const out = []
  for (const rawSegment of segments) {
    const tokens = unwrapPrefix(skipRedirections(rawSegment))
    if (tokens.length === 0) continue
    const exe = String(tokens[0])
    const basename = baseNameOf(exe).toLowerCase()
    if (basename === 'cmd' || basename === 'cmd.exe') {
      const mode = tokens.findIndex((item, index) => index > 0 && /^[/-][ck]$/i.test(item))
      if (mode > 0 && depth < 3) {
        const payload = tokens.slice(mode + 1).join(' ')
        out.push(...parseAdbInvocations(payload, depth + 1))
      }
      continue
    }
    if (['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'].includes(basename)) {
      const mode = tokens.findIndex((item, index) => index > 0 && /^[-/](c|command)$/i.test(item))
      if (mode > 0 && depth < 3) {
        const payload = tokens.slice(mode + 1).join(' ')
        out.push(...parseAdbInvocations(payload, depth + 1))
      }
      continue
    }
    if (basename !== 'adb' && basename !== 'adb.exe') continue
    const args = tokens.slice(1)
    const info = summarizeAdbArgs(args)
    out.push({ ...info, args })
  }
  return out
}

/** 从一段 shell/PowerShell/终端输入中识别直接执行的 adb 命令（按出现顺序）。 */
export function parseAdbInvocations(command, depth = 0) {
  const segments = tokenizeCommand(command)
  return parseInvocationsFromTokens(segments, depth)
}

/** 只有 shell/终端类工具才包含可识别的命令行。 */
export function extractToolCommand(toolName, args) {
  const key = SHELL_TOOLS.get(String(toolName ?? ''))
  if (!key) return null
  if (!args || typeof args !== 'object') return null
  const command = args[key]
  if (typeof command !== 'string' || command.length === 0) return null
  // 终端未提交的输入只是键入内容，还没执行；只有会回车的 send 才视为一条命令。
  if (toolName === 'terminal_send' && args.submit === false) return null
  return { tool: toolName, command, terminal: toolName === 'terminal_send' || toolName === 'write_stdin' }
}

/** 由 -s 序列号生成历史设备元数据；无法确定设备时返回 null。 */
export function adbDeviceFromSerial(serial) {
  if (typeof serial !== 'string' || serial.length === 0) return null
  return { deviceId: 'android:' + serial, platform: 'android', serial }
}

/**
 * 直接 adb 调用是否应触发自动打开，以及对应的设备序列号。
 * - 只对带明确设备目标（-s serial）的主动设备操作（category=operation）触发；
 * - 顶层 `adb connect <地址>` 是带明确目标的连接管理操作，也触发；
 * - 只读查询（devices/version/get-state/getprop/dumpsys 等）、无 -s 目标的操作、
 *   disconnect/pair/tcpip/reverse 等其余连接管理不触发，避免纯查询或断开操作抢焦点。
 */
export function adbAutoOpenSerial(invocation) {
  if (!invocation || typeof invocation !== 'object') return ''
  if (invocation.category === 'operation') {
    return typeof invocation.serial === 'string' ? invocation.serial.trim() : ''
  }
  if (invocation.category === 'connection' && String(invocation.subcommand ?? '').toLowerCase() === 'connect') {
    const rawArgs = Array.isArray(invocation.args) ? invocation.args.map((item) => String(item ?? '')) : []
    const { rest } = parseGlobalOptions(rawArgs)
    const address = rest.slice(1).find((token) => token.length > 0 && !token.startsWith('-'))
    return typeof address === 'string' ? address.trim() : ''
  }
  return ''
}

/** 为一条 DSH 工具命令里的直接 adb 调用构造自动打开事件（按目标设备去重，保持出现顺序）。 */
export function adbAutoOpenEvents(invocations, { time = Date.now(), tool = '' } = {}) {
  const events = []
  const seen = new Set()
  for (const invocation of Array.isArray(invocations) ? invocations : []) {
    const serial = adbAutoOpenSerial(invocation)
    if (!serial) continue
    const device = adbDeviceFromSerial(serial)
    if (!device) continue
    const key = device.deviceId || device.platform + ':' + device.serial
    if (seen.has(key)) continue
    seen.add(key)
    events.push({
      type: 'operation-start',
      action: 'adb',
      title: 'ADB 命令',
      source: 'adb',
      category: invocation.category,
      ...(typeof invocation.summary === 'string' && invocation.summary ? { summary: invocation.summary } : {}),
      ...(tool ? { tool } : {}),
      device,
      time
    })
  }
  return events
}

/** 不改执行、只决定工具返回后的结果元数据；后台任务与未结束的终端命令标记 pending。 */
export function classifyToolResult(toolName, result) {
  if (!result || typeof result !== 'object') return { ok: true, pending: false }
  if (result.isError) {
    const code = result.error?.code || result.error?.name || 'TOOL_ERROR'
    return { ok: false, pending: false, errorCode: String(code).slice(0, 64) }
  }
  const value = result.value
  const name = String(toolName ?? '')
  if (name === 'pwsh' || name === 'bash') {
    if (!value || typeof value !== 'object') return { ok: true, pending: false }
    if (value.kind === 'background' || value.jobId) return { ok: true, pending: true }
    if (value.timedOut) return { ok: false, pending: false, errorCode: 'TIMEOUT' }
    if (value.aborted) return { ok: false, pending: false, errorCode: 'ABORTED' }
    if (Number.isFinite(value.exitCode) && value.exitCode !== 0) return { ok: false, pending: false, errorCode: 'EXIT_' + value.exitCode }
    if (value.sandbox?.denied) return { ok: false, pending: false, errorCode: 'SANDBOX_DENIED' }
    return { ok: true, pending: false }
  }
  if (name === 'terminal_send' || name === 'write_stdin') {
    if (!value || typeof value !== 'object') return { ok: true, pending: false }
    if (value.kind === 'background' || value.jobId) return { ok: true, pending: true }
    const status = value.sessionStatus
    if (status && status.kind === 'exited') {
      const code = status.exitCode
      return Number.isFinite(code) && code !== 0
        ? { ok: false, pending: false, errorCode: 'EXIT_' + code }
        : { ok: true, pending: false }
    }
    if (value.waitReason === 'timeout') return { ok: true, pending: true }
    return { ok: true, pending: false }
  }
  return { ok: true, pending: false }
}

/** 为插件高级动作生成脱敏摘要；输入文本只计长度，文件路径只留文件名。 */
export function summarizeActionArgs(action, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
  const num = (value) => Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.round(Number(value)) : '?'
  const name = String(action ?? '')
  const base = (value) => {
    const text = String(value ?? '').replace(/[\\/]+$/, '')
    const parts = text.split(/[\\/]/)
    return parts[parts.length - 1] || '文件'
  }
  const textLen = (value) => Array.from(String(value ?? '')).length
  switch (name) {
    case 'tap': return '点击 (' + num(args.x) + ', ' + num(args.y) + ')'
    case 'long-press': return '长按 (' + num(args.x) + ', ' + num(args.y) + ') ' + num(args.durationMs ?? 800) + 'ms'
    case 'swipe': return '滑动 (' + num(args.fromX) + ', ' + num(args.fromY) + ') → (' + num(args.toX) + ', ' + num(args.toY) + ') ' + num(args.durationMs ?? 300) + 'ms'
    case 'press-key': return '按键 ' + String(args.key ?? '?')
    case 'input-text': return '输入文本（' + textLen(args.text) + ' 字符）'
    case 'install-app': return args.apkPath || args.path ? '安装应用 ' + base(args.apkPath ?? args.path) : '安装应用'
    case 'uninstall-app': return args.packageName ? '卸载应用 ' + String(args.packageName) : '卸载应用'
    case 'push-file': return '推送文件 ' + base(args.localPath) + ' → ' + base(args.remotePath)
    case 'pull-file': return '拉取文件 ' + base(args.remotePath) + (args.outputPath ? ' → ' + base(args.outputPath) : '')
    case 'screenshot': return args.outputPath ? '截屏 → ' + base(args.outputPath) : '截屏'
    case 'record-screen': return args.outputPath ? '录屏 → ' + base(args.outputPath) : '录屏'
    case 'notification-panel': return '打开通知面板'
    case 'screen-on': return '点亮屏幕'
    case 'screen-off': return '熄灭屏幕'
    case 'unlock': return '解锁屏幕'
    case 'list-devices': return '列出设备（adb devices -l）'
    case 'select-device': return '选择设备'
    case 'get-device-state': return '读取设备状态'
    default: return ''
  }
}
