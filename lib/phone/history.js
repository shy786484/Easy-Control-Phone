// 手机操作历史（供侧栏手机页签底部历史页展示）：内存保留最近 MAX_RECORDS 条，
// 可选持久化为 JSON；记录时间/设备/动作/状态/耗时/来源/类别/脱敏摘要，不保存输入文本明文、完整文件路径或内容。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const MAX_HISTORY_RECORDS = 500
const SUMMARY_MAX = 240
const COMMAND_MAX = 24
const SOURCES = new Set(['plugin', 'adb', 'manual', 'system'])
const CATEGORIES = new Set(['operation', 'readonly', 'connection'])
const SOURCE_LABELS = Object.freeze({ plugin: '插件', adb: 'ADB', manual: '投屏手动', system: '系统' })
const CATEGORY_LABELS = Object.freeze({ operation: '操作 设备操作', readonly: '只读', connection: '连接管理' })
const sleeper = new Int32Array(new SharedArrayBuffer(4))
const sleepSync = (ms) => { try { Atomics.wait(sleeper, 0, 0, ms) } catch {} }
const LOCK_WAIT_MS = 8000
const LOCK_STALE_MS = 30000
const RENAME_RETRY_MS = 1200
const READ_FLUSH_WAIT_MS = 120
const READ_FLUSH_RENAME_MS = 300
const PENDING_FLUSH_INTERVAL_MS = 2000
const LOCK_RELEASE_ATTEMPTS = 30
const READ_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EAGAIN', 'EMFILE', 'ENFILE'])
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EAGAIN', 'ENOENT', 'EMFILE', 'ENFILE'])
function historyError(code, message, cause) {
  const error = new Error(message)
  error.code = code
  if (cause !== undefined) error.cause = cause
  return error
}
function compareRecords(left, right) {
  return (left.time - right.time) || (left.seq - right.seq)
}

function cleanSummary(value, max = SUMMARY_MAX) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanCommands(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const text = cleanSummary(item, SUMMARY_MAX)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= COMMAND_MAX) break
  }
  return out
}

function normalizeLimit(limit) {
  const value = Number(limit)
  if (!Number.isFinite(value) || value <= 0) return MAX_HISTORY_RECORDS
  return Math.min(MAX_HISTORY_RECORDS, Math.floor(value))
}

function deviceInfo(device) {
  if (!device || typeof device !== 'object') return null
  const out = { deviceId: String(device.deviceId || ''), platform: String(device.platform || ''), serial: String(device.serial || '') }
  if (typeof device.model === 'string' && device.model.length > 0) out.model = device.model
  if (typeof device.connection === 'string' && device.connection.length > 0) out.connection = device.connection
  out.displayName = device.model || device.serial || out.deviceId || '未知设备'
  return out
}

/**
 * 记录一次 AI 模型手机操作的元数据。返回记录本身（含 id/seq/time）。
 * @param {{action:string,title?:string,device?:object|null,ok:boolean,errorCode?:string,startedAt?:number,finishedAt?:number}} entry
 */
export function createHistoryStore({
  filePath = null,
  persist = false,
  max = MAX_HISTORY_RECORDS,
  now = () => Date.now(),
  lockWaitMs = LOCK_WAIT_MS,
  lockStaleMs = LOCK_STALE_MS,
  renameRetryMs = RENAME_RETRY_MS
} = {}) {
  const capacity = normalizeLimit(max)
  const lockTimeout = Number.isFinite(Number(lockWaitMs)) && Number(lockWaitMs) > 0 ? Number(lockWaitMs) : LOCK_WAIT_MS
  const staleLockMs = Number.isFinite(Number(lockStaleMs)) && Number(lockStaleMs) > 0 ? Number(lockStaleMs) : LOCK_STALE_MS
  const renameBudget = Number.isFinite(Number(renameRetryMs)) && Number(renameRetryMs) >= 0 ? Number(renameRetryMs) : RENAME_RETRY_MS
  const tempNonce = Math.random().toString(36).slice(2, 8)
  let records = []
  let nextSeq = 1
  let loaded = false
  let primed = false
  let tempCounter = 0
  let lastPendingFlushAt = 0
  // 本实例已返回但尚未确认写入磁盘的记录：磁盘重载时合并保留，由后续持锁访问重试落盘，绝不被旧磁盘快照覆盖丢弃。
  const unsaved = new Set()
  function lockStamp(lock) {
    try {
      const info = statSync(lock)
      return `${info.ino}:${info.birthtimeMs}:${info.mtimeMs}`
    } catch { return null }
  }
  function releaseLock(held) {
    if (!held) return
    const { lock, stamp } = held
    const stillOwned = () => !stamp || lockStamp(lock) === stamp
    if (!stillOwned()) return
    for (let attempt = 0; attempt < LOCK_RELEASE_ATTEMPTS; attempt += 1) {
      try { rmdirSync(lock); return } catch (error) {
        if (error?.code === 'ENOENT') return
        if (!stillOwned()) return
        sleepSync(2 + Math.min(10, attempt))
      }
    }
  }
  /**
   * 获取跨进程目录锁：等待期间遇到 EEXIST 与 Windows 删除待完成时的 EPERM/ENOENT 等瞬时错误一律重试；
   * 超过等待预算则抛出 HISTORY_LOCK_TIMEOUT，由调用方降级处理，绝不在未持锁时读写磁盘。
   */
  function acquireLock(waitMs = lockTimeout) {
    if (!filePath || !persist) return null
    const lock = `${filePath}.lock`
    const wait = Number.isFinite(Number(waitMs)) && Number(waitMs) > 0 ? Number(waitMs) : lockTimeout
    const deadline = Date.now() + wait
    let lastError = null
    let lastStaleCheck = 0
    for (;;) {
      try { mkdirSync(dirname(filePath), { recursive: true }) } catch (error) { lastError = error }
      try {
        mkdirSync(lock)
        return { lock, stamp: lockStamp(lock) }
      } catch (error) { lastError = error }
      const now = Date.now()
      if (now - lastStaleCheck >= 200) {
        lastStaleCheck = now
        try {
          const info = statSync(lock)
          if (now - info.mtimeMs > staleLockMs) {
            const current = statSync(lock)
            // 二次确认仍是同一把过期锁，再原子改名隔离后清理，避免误删其他进程刚重建的新锁。
            if (current.ino === info.ino && current.birthtimeMs === info.birthtimeMs && current.mtimeMs === info.mtimeMs) {
              const stale = `${lock}.stale-${process.pid}-${(tempCounter += 1)}-${tempNonce}`
              try {
                renameSync(lock, stale)
                try { rmdirSync(stale) } catch { try { unlinkSync(stale) } catch {} }
              } catch {}
            }
          }
        } catch {}
      }
      if (Date.now() >= deadline) throw historyError('HISTORY_LOCK_TIMEOUT', `历史文件锁等待超时（${Math.round(wait)}ms）`, lastError)
      sleepSync(3 + Math.floor(Math.random() * 5))
    }
  }
  function load() {
    if (loaded) return
    loaded = true
    if (!filePath || !persist) return
    const result = readDiskRecords()
    if (!result.valid) { records = []; return }
    records = [...result.disk.values()].slice(-capacity)
    nextSeq = records.reduce((peak, item) => Math.max(peak, Number(item.seq) || 0), 0) + 1
  }
  /** 读取磁盘完整快照；仅在合法对象且含 records 数组时返回 valid，缺失/损坏/瞬时读取失败均交回调用方保留内存。 */
  function readDiskRecords() {
    let text = null
    let readError = null
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try { text = readFileSync(filePath, 'utf8'); readError = null; break } catch (error) {
        readError = error
        if (!READ_RETRY_CODES.has(error?.code) || attempt === 3) break
        sleepSync(2 + attempt * 3)
      }
    }
    if (readError) return { valid: false, failure: readError.code === 'ENOENT' ? 'missing' : 'read-error' }
    let raw
    try { raw = JSON.parse(text) } catch { return { valid: false, failure: 'invalid' } }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.records)) return { valid: false, failure: 'invalid' }
    const disk = new Map()
    for (const item of raw.records) {
      if (item && typeof item === 'object' && typeof item.action === 'string') disk.set(item.id, item)
    }
    return { valid: true, disk }
  }
  /**
   * 以磁盘快照替换内存，并合并本实例尚未落盘的记录；若其他进程已占用相同 seq，则为未落盘条目重新编号
   * （同步更新已返回的对象），再按 (time, seq) 排序、截断到最近 capacity 条。
   */
  function applyDisk(disk) {
    for (const item of [...unsaved]) {
      if (!item || typeof item !== 'object') { unsaved.delete(item); continue }
      const onDisk = disk.get(item.id)
      // 仅当磁盘已有完全相同的条目才视为已落盘；相同 id 但内容不同（极端同毫秒同 seq 碰撞）保留并重新编号，避免静默顶掉新记录。
      if (onDisk && JSON.stringify(onDisk) === JSON.stringify(item)) unsaved.delete(item)
    }
    const pending = [...unsaved].sort(compareRecords)
    const usedSeqs = new Set()
    let peak = 0
    for (const item of disk.values()) {
      const seq = Number(item.seq) || 0
      usedSeqs.add(seq)
      if (seq > peak) peak = seq
    }
    for (const item of pending) {
      let seq = Number(item.seq) || 0
      if (usedSeqs.has(seq)) {
        peak += 1
        seq = peak
        item.seq = seq
        item.id = `${item.time}-${seq}`
      }
      usedSeqs.add(seq)
      if (seq > peak) peak = seq
    }
    records = [...disk.values(), ...pending].sort(compareRecords).slice(-capacity)
    for (const item of [...unsaved]) {
      if (!records.includes(item)) unsaved.delete(item)
    }
    nextSeq = records.reduce((value, item) => Math.max(value, Number(item.seq) || 0), 0) + 1
  }
  /**
   * 每次访问前重新读取磁盘：宿主、CLI 与并发写入是不同进程，持久化文件是唯一共享真相。
   * 成功解析时直接以磁盘记录替换内存（不合并旧内存快照），任一进程 clear() 后旧实例才不会把已清除记录写回；
   * 本实例尚未落盘的新记录另行合并保留。文件缺失或损坏时保留内存记录，等待下次写入修复。
   */
  function reloadFromDisk() {
    if (!filePath || !persist) return 'disabled'
    const result = readDiskRecords()
    if (!result.valid) return result.failure
    applyDisk(result.disk)
    return 'ok'
  }
  /** 供宿主侧轮询：读取其他进程（手机操作 CLI）新追加的记录，并返回本次新增项。 */
  function syncFromDisk() {
    if (!filePath || !persist) return []
    const known = new Set(records.map((item) => item.id))
    const knownRecords = new Set(records)
    flushPending()
    reloadFromDisk()
    // 已存在对象即使因 seq 冲突重编号也不是新增；仅磁盘/其他进程新增条目才上报。
    const fresh = records.filter((item) => !known.has(item.id) && !knownRecords.has(item))
    // 首次同步只建立基线，不把磁盘中已有的旧记录当作刚刚发生的操作。
    if (!primed) {
      primed = true
      return []
    }
    return fresh
  }
  // 宿主启动时先建立基线：预读历史文件但不上报旧记录。
  if (filePath && persist) {
    load()
    reloadFromDisk()
    primed = true
  }
  /** 在临时文件写入完整快照后原子重命名覆盖；Windows 被杀毒/索引器或并发读短暂占用时在预算内退避重试。 */
  function persistNow(budgetMs = renameBudget) {
    if (!filePath || !persist) return true
    let target = null
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      target = `${filePath}.${process.pid}.${(tempCounter += 1)}.${tempNonce}.tmp`
      writeFileSync(target, JSON.stringify({ version: 1, records }), 'utf8')
      const budget = Number.isFinite(Number(budgetMs)) && Number(budgetMs) >= 0 ? Number(budgetMs) : renameBudget
      const deadline = Date.now() + budget
      let attempt = 0
      for (;;) {
        try {
          renameSync(target, filePath)
          return true
        } catch (error) {
          if (!RENAME_RETRY_CODES.has(error?.code) || Date.now() >= deadline) break
          sleepSync(Math.min(60, 5 + attempt * 3))
          attempt += 1
        }
      }
    } catch {}
    if (target) { try { unlinkSync(target) } catch {} }
    return false
  }
  function buildEntry(input = {}) {
    const finishedAt = Number.isFinite(input.finishedAt) ? input.finishedAt : now()
    const startedAt = Number.isFinite(input.startedAt) ? input.startedAt : finishedAt
    const ok = input.ok === true
    const summary = cleanSummary(input.summary)
    const commands = cleanCommands(input.commands)
    const source = SOURCES.has(input.source) ? input.source : 'plugin'
    const category = CATEGORIES.has(input.category) ? input.category : 'operation'
    return {
      id: `${finishedAt}-${nextSeq}`,
      seq: nextSeq,
      time: finishedAt,
      durationMs: Math.max(0, finishedAt - startedAt),
      action: String(input.action || 'unknown'),
      title: String(input.title || input.action || ''),
      ok,
      ...(input.errorCode ? { errorCode: String(input.errorCode) } : {}),
      ...(input.device ? { device: deviceInfo(input.device) } : {}),
      ...(input.source !== undefined ? { source } : {}),
      ...(input.category !== undefined || input.source !== undefined ? { category } : {}),
      ...(summary ? { summary } : {}),
      ...(commands.length ? { commands } : {}),
      ...(input.pending === true ? { pending: true } : {})
    }
  }
  /**
   * 仅在持有跨进程锁时读取最新磁盘、合并待落盘记录、追加并原子写入。
   * 持久化失败时记录留在 unsaved（不被后续磁盘重载覆盖），后续持锁访问继续重试写盘，不向调用方抛出以免破坏工具执行。
   * 拿不到锁时绝不无锁读-改-写磁盘，同样只保留为待落盘记录。
   */
  function record(input = {}) {
    let lock = null
    try { lock = acquireLock(lockTimeout) } catch {}
    if (lock) {
      try {
        load()
        const reloadState = reloadFromDisk()
        const entry = buildEntry(input)
        nextSeq += 1
        records = [...records, entry].sort(compareRecords)
        if (records.length > capacity) records = records.slice(-capacity)
        // 磁盘快照瞬时不可读时不得用可能过期的内存快照覆盖磁盘，保留为待落盘记录等待后续重试。
        if (reloadState === 'read-error') {
          if (records.includes(entry)) unsaved.add(entry)
          return entry
        }
        if (persistNow()) unsaved.clear()
        else if (records.includes(entry)) unsaved.add(entry)
        return entry
      } finally { releaseLock(lock) }
    }
    load()
    reloadFromDisk()
    const entry = buildEntry(input)
    nextSeq += 1
    records = [...records, entry].sort(compareRecords).slice(-capacity)
    if (records.includes(entry)) unsaved.add(entry)
    return entry
  }
  /** 宿主轮询等只读访问发现待落盘记录时，节流尝试持锁补写；失败仅保留内存，不阻塞轮询。 */
  function flushPending(waitMs = READ_FLUSH_WAIT_MS, budgetMs = Math.min(renameBudget, READ_FLUSH_RENAME_MS)) {
    if (!filePath || !persist || unsaved.size === 0) return
    const attemptedAt = Date.now()
    if (attemptedAt - lastPendingFlushAt < PENDING_FLUSH_INTERVAL_MS) return
    lastPendingFlushAt = attemptedAt
    let lock = null
    try { lock = acquireLock(waitMs) } catch { return }
    try {
      load()
      if (reloadFromDisk() === 'read-error') return
      if (persistNow(budgetMs)) unsaved.clear()
    } finally { releaseLock(lock) }
  }
  function list({ device, action, query, ok, source, category, limit, offset } = {}) {
    flushPending()
    load()
    reloadFromDisk()
    let items = records.slice().reverse()
    if (typeof device === 'string' && device.trim() && device !== 'all') {
      const needle = device.trim().toLowerCase()
      items = items.filter((item) => [item.device?.deviceId, item.device?.serial, item.device?.model, item.device?.displayName]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle)))
    }
    if (typeof action === 'string' && action.trim() && action !== 'all') {
      const wanted = action.trim().toLowerCase()
      items = items.filter((item) => item.action.toLowerCase() === wanted || item.title.toLowerCase() === wanted)
    }
    if (ok === true || ok === false) items = items.filter((item) => item.ok === ok)
    if (typeof source === 'string' && source.trim() && source !== 'all') {
      const wanted = source.trim().toLowerCase()
      items = items.filter((item) => String(item.source || 'plugin').toLowerCase() === wanted)
    }
    if (typeof category === 'string' && category.trim() && category !== 'all') {
      const wanted = category.trim().toLowerCase()
      items = items.filter((item) => String(item.category || 'operation').toLowerCase() === wanted)
    }
    if (typeof query === 'string' && query.trim()) {
      const needle = query.trim().toLowerCase()
      items = items.filter((item) => [item.action, item.title, item.errorCode, item.summary, ...(Array.isArray(item.commands) ? item.commands : []), item.source, SOURCE_LABELS[item.source || 'plugin'], item.category, CATEGORY_LABELS[item.category || 'operation'], item.device?.deviceId, item.device?.serial, item.device?.model, item.device?.displayName, item.device?.platform]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle)))
    }
    const start = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0
    const take = normalizeLimit(limit)
    const page = items.slice(start, start + take)
    return { total: items.length, records: page, max: capacity }
  }
  function clear() {
    if (!filePath || !persist) {
      load()
      records = []
      unsaved.clear()
      return
    }
    let lock
    try { lock = acquireLock(lockTimeout) } catch (error) {
      throw historyError('HISTORY_LOCK_TIMEOUT', '清除历史失败：未能获取历史文件锁', error)
    }
    try {
      load()
      const previousRecords = records
      const previousUnsaved = new Set(unsaved)
      records = []
      unsaved.clear()
      if (!persistNow()) {
        records = previousRecords
        unsaved.clear()
        for (const item of previousUnsaved) unsaved.add(item)
        throw historyError('HISTORY_PERSIST_FAILED', '清除历史失败：无法写入历史文件')
      }
    } finally { releaseLock(lock) }
  }
  return { record, list, clear, syncFromDisk, get size() { flushPending(); load(); reloadFromDisk(); return records.length }, get filePath() { return filePath }, get max() { return capacity } }
}

/** 从动作层 getSettings() 推导历史文件路径与是否启用持久化。 */

/** 事件日志路径：与历史文件同目录；手机操作 CLI 是独立进程，用事件日志通知宿主实时打开投屏。 */
export function eventsPathFor(historyFile) {
  if (!historyFile) return null
  return join(dirname(historyFile), 'events.jsonl')
}

const MAX_EVENT_BYTES = 256 * 1024
const KEEP_EVENTS = 120

/**
 * 跨进程操作事件日志（JSONL）：CLI 进程 emit(operation-start / operation)，宿主 poll() 增量读取。
 * 事件只含动作名、标题、目标设备元数据与时间，不保存输入文本或文件路径。
 */
export function createEventLog(filePath, { now = () => Date.now(), maxBytes = MAX_EVENT_BYTES } = {}) {
  const known = new Set()
  let primed = false
  let counter = 0
  function readAll() {
    if (!filePath || !existsSync(filePath)) return []
    try {
      const raw = readFileSync(filePath, 'utf8')
      const out = []
      for (const line of raw.split(/\r?\n/)) {
        const text = line.trim()
        if (!text) continue
        try { const parsed = JSON.parse(text); if (parsed && typeof parsed === 'object' && typeof parsed.id === 'string') out.push(parsed) } catch {}
      }
      return out
    } catch { return [] }
  }
  function trimIfNeeded() {
    if (!filePath) return
    try {
      if (statSync(filePath).size <= maxBytes) return
      const kept = readAll().slice(-KEEP_EVENTS)
      writeFileSync(filePath, kept.map((item) => JSON.stringify(item)).join('\n') + (kept.length > 0 ? '\n' : ''), 'utf8')
    } catch {}
  }
  function emit(event) {
    if (!filePath || !event || typeof event !== 'object') return null
    const stamped = { ...event, id: typeof event.id === 'string' && event.id ? event.id : `${now()}-${process.pid}-${(counter += 1)}`, emittedAt: now() }
    try {
      mkdirSync(dirname(filePath), { recursive: true })
      appendFileSync(filePath, `${JSON.stringify(stamped)}\n`, 'utf8')
      trimIfNeeded()
    } catch {}
    return stamped
  }
  /** 首次调用建立基线（返回空），之后只返回上次轮询后新出现的事件（按 id 去重）。 */
  function poll() {
    const all = readAll()
    const fresh = []
    for (const event of all) {
      if (known.has(event.id)) continue
      known.add(event.id)
      if (primed) fresh.push(event)
    }
    primed = true
    return fresh
  }
  // 宿主启动时预读现有日志作为基线，不把旧事件当作新操作广播。
  if (filePath) { for (const event of readAll()) known.add(event.id); primed = true }
  return { path: filePath, emit, poll }
}

export function historyOptionsFromSettings(settings, env = {}, fallbackDir = '') {
  const value = settings && typeof settings === 'object' ? settings : {}
  const environment = env && typeof env === 'object' ? env : {}
  const persist = value.historyPersist !== false && environment.EASY_CONTROL_PHONE_HISTORY_DISABLE !== '1'
  let filePath = typeof environment.EASY_CONTROL_PHONE_HISTORY_FILE === 'string' ? environment.EASY_CONTROL_PHONE_HISTORY_FILE.trim() : ''
  if (filePath.length === 0 && typeof value.historyFile === 'string') filePath = value.historyFile.trim()
  if (filePath.length === 0 && persist) {
    let dshHome = typeof environment.DSH_HOME === 'string' && environment.DSH_HOME.length > 0 ? environment.DSH_HOME : ''
    if (dshHome.length === 0 && typeof environment.DSH_PROFILE_DIR === 'string' && environment.DSH_PROFILE_DIR.length > 0) {
      dshHome = dirname(dirname(environment.DSH_PROFILE_DIR))
    }
    // 未提供 DSH 环境（离线脚本/测试）时不写用户主目录，历史仅保存在内存中。
    if (dshHome.length > 0) filePath = join(dshHome, 'tmp', 'easy-control-phone', 'history.json')
  }
  return { persist: persist && filePath.length > 0, filePath: filePath.length > 0 ? filePath : null }
}
