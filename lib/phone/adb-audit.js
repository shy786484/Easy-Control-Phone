// 服务端发起的 ADB 审计：收集插件高级操作内部的 adb 命令，或把记录写入共享历史。
import { AsyncLocalStorage } from 'node:async_hooks'
import { adbAutoOpenEvents, adbDeviceFromSerial, classifyToolResult, extractToolCommand, parseAdbInvocations, summarizeAdbArgs } from './adb-command.js'

const commandContext = new AsyncLocalStorage()
const MAX_COLLECTED = 24

/** 当前异步操作是否正在收集内部 adb 命令；有收集器时返回 bucket 数组，否则 null。 */
export function getCommandCollector() {
  const bucket = commandContext.getStore()
  return Array.isArray(bucket) ? bucket : null
}

/** 把一条内部 adb 命令摘要放进当前操作的 commands；没有收集器时返回 false。 */
export function addCollectedCommand(summary) {
  const bucket = commandContext.getStore()
  if (!Array.isArray(bucket)) return false
  const text = String(summary ?? '').trim()
  if (text && bucket.length < MAX_COLLECTED && !bucket.includes(text)) bucket.push(text)
  return true
}

/** 运行一个高级操作并收集其内部 adb 命令；失败时把已收集的 commands 附在错误上。 */
export async function collectAdbCommands(fn) {
  const bucket = []
  try {
    const value = await commandContext.run(bucket, fn)
    return { value, commands: [...bucket] }
  } catch (error) {
    if (error && typeof error === 'object') {
      try { Object.defineProperty(error, 'adbCommands', { value: [...bucket], enumerable: false, configurable: true }) } catch {}
    }
    throw error
  }
}

/** 内置 Adb.run/execOut 每次执行的统一回调：操作内有收集器则并入高级记录，否则独立记录。 */
export function handleAdbCommand(historyStore, info = {}) {
  const parsed = summarizeAdbArgs(info.args)
  if (addCollectedCommand(parsed.summary)) return null
  if (!historyStore || typeof historyStore.record !== 'function') return null
  const ok = info.ok !== false
  try {
    return historyStore.record({
      action: 'adb',
      title: 'ADB 命令',
      source: 'adb',
      category: parsed.category,
      summary: parsed.summary,
      device: adbDeviceFromSerial(parsed.serial),
      ok,
      ...(ok ? {} : { errorCode: info.errorCode || 'ADB_FAILED' }),
      startedAt: info.startedAt,
      finishedAt: info.finishedAt
    })
  } catch { return null }
}

function recordToolInvocations(historyStore, invocations, { tool, startedAt, finishedAt, result }) {
  const outcome = classifyToolResult(tool, result)
  for (const invocation of invocations) {
    const entry = {
      action: 'adb',
      title: 'ADB 命令',
      source: 'adb',
      category: invocation.category,
      summary: invocation.summary,
      device: adbDeviceFromSerial(invocation.serial),
      ok: outcome.ok,
      ...(outcome.ok ? {} : { errorCode: outcome.errorCode || 'ADB_COMMAND_FAILED' }),
      ...(outcome.pending ? { pending: true } : {}),
      startedAt,
      finishedAt
    }
    try { historyStore.record(entry) } catch {}
  }
}

/** 直接记录一段 DSH 工具命令中的全部 adb 调用（用于单元测试或独立调用）。 */
export function recordToolCommand(historyStore, { tool, command, startedAt, finishedAt, result }) {
  const parsed = extractToolCommand(tool, command) || { command, tool }
  const invocations = parseAdbInvocations(parsed.command)
  if (invocations.length === 0) return []
  recordToolInvocations(historyStore, invocations, { tool, startedAt, finishedAt, result })
  return invocations
}

/**
 * 创建 DSH tools/execute 中间件：只观察、不改参数/执行/结果；命令仍交给原始 next 执行。
 * onAutoOpen 收到对带目标设备的直接 adb 主动操作构造的 operation-start 事件（在 next() 之前、按目标设备去重）。
 * 事件派发完全隔离：onAutoOpen 同步抛错或返回 rejected Promise 都不影响工具执行与结果。
 */
export function createToolAuditMiddleware({ historyStore, now = () => Date.now(), onAutoOpen = null } = {}) {
  return async function toolAuditMiddleware(exec, next) {
    const extracted = extractToolCommand(exec?.name, exec?.arguments)
    if (!extracted) return next()
    const startedAt = now()
    let invocations = []
    try { invocations = parseAdbInvocations(extracted.command) } catch { invocations = [] }
    if (typeof onAutoOpen === 'function' && invocations.length > 0) {
      let events = []
      try { events = adbAutoOpenEvents(invocations, { time: startedAt, tool: extracted.tool }) } catch { events = [] }
      for (const event of events) {
        try {
          const dispatched = onAutoOpen(event)
          if (dispatched && typeof dispatched.then === 'function') dispatched.then(() => {}, () => {})
        } catch {}
      }
    }
    let result
    try {
      result = await next()
    } catch (error) {
      try {
        if (invocations.length > 0) recordToolInvocations(historyStore, invocations, {
          tool: extracted.tool, startedAt, finishedAt: now(),
          result: { isError: true, error: { code: error?.code || 'TOOL_THREW' } }
        })
      } catch {}
      throw error
    }
    if (historyStore && typeof historyStore.record === 'function') {
      try {
        recordToolInvocations(historyStore, invocations, {
          tool: extracted.tool, startedAt, finishedAt: now(), result
        })
      } catch {}
    }
    return result
  }
}
