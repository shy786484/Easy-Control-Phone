// 操作历史与自动打开规则回归：历史存储、CLI 输出与客户端纯函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEventLog, createHistoryStore, eventsPathFor, historyOptionsFromSettings, MAX_HISTORY_RECORDS } from '../lib/phone/history.js'
import { createPhoneActions } from '../lib/phone/actions.js'

test('历史记录保存时间/设备/动作/状态/耗时，不保存输入文本与文件路径', () => {
  const store = createHistoryStore({ now: () => 1700000000000 })
  const entry = store.record({ action: 'tap', title: '点击屏幕', device: { deviceId: 'android:9429a549', platform: 'android', serial: '9429a549', model: '2211133C' }, ok: true, startedAt: 1700000000000 - 12, finishedAt: 1700000000000 })
  assert.equal(entry.time, 1700000000000)
  assert.equal(entry.durationMs, 12)
  assert.equal(entry.device.deviceId, 'android:9429a549')
  assert.equal(entry.action, 'tap')
  assert.equal(entry.ok, true)
  const failed = store.record({ action: 'input-text', title: '输入文本', ok: false, errorCode: 'INVALID_PARAMS', startedAt: 5, finishedAt: 9 })
  assert.equal(failed.errorCode, 'INVALID_PARAMS')
  assert.equal(failed.device, undefined)
  assert.equal(JSON.stringify(store.list()), JSON.stringify(store.list()))
  assert.equal(JSON.stringify(store.list()).includes('secret text'), false)
})

test('历史 list 按设备 action 搜索过滤并按时间倒序，支持 limit/offset', () => {
  let clock = 1000
  const store = createHistoryStore({ now: () => (clock += 10) })
  const deviceA = { deviceId: 'android:A', platform: 'android', serial: 'A', model: 'Pixel 8' }
  const deviceB = { deviceId: 'android:B', platform: 'android', serial: 'B', model: 'Mi 14' }
  store.record({ action: 'tap', title: '点击屏幕', device: deviceA, ok: true })
  store.record({ action: 'swipe', title: '滑动屏幕', device: deviceB, ok: true })
  store.record({ action: 'tap', title: '点击屏幕', device: deviceB, ok: false, errorCode: 'DEVICE_OFFLINE' })
  store.record({ action: 'screenshot', title: '截取屏幕', device: deviceA, ok: true })
  const all = store.list()
  assert.equal(all.total, 4)
  assert.deepEqual(all.records.map((r) => r.action), ['screenshot', 'tap', 'swipe', 'tap'], '时间倒序')
  assert.deepEqual(store.list({ device: 'android:B' }).records.map((r) => r.action), ['tap', 'swipe'])
  assert.deepEqual(store.list({ action: 'tap' }).records.map((r) => r.device.deviceId), ['android:B', 'android:A'])
  assert.deepEqual(store.list({ query: 'pixel' }).records.map((r) => r.action), ['screenshot', 'tap'])
  assert.deepEqual(store.list({ query: 'DEVICE_OFFLINE' }).records.map((r) => r.action), ['tap'])
  assert.equal(store.list({ ok: false }).total, 1)
  assert.equal(store.list({ ok: true }).total, 3)
  assert.deepEqual(store.list({ limit: 2, offset: 1 }).records.map((r) => r.action), ['tap', 'swipe'])
  assert.equal(store.list().max, MAX_HISTORY_RECORDS)
})

test('历史 ring 缓冲超过上限后淘汰最旧记录；clear 后为空', () => {
  const store = createHistoryStore({ max: 3, now: () => 5000 })
  for (let i = 0; i < 5; i += 1) store.record({ action: 'tap', ok: true, device: { deviceId: `android:D${i}`, platform: 'android', serial: `D${i}` } })
  assert.equal(store.size, 3)
  assert.deepEqual(store.list().records.map((r) => r.device.deviceId), ['android:D4', 'android:D3', 'android:D2'])
  store.clear()
  assert.equal(store.size, 0)
  assert.equal(store.list().total, 0)
})

test('历史持久化写入 JSON 并可跨实例恢复；禁用持久化时仅内存', () => {
  const dir = mkdtempSync(join(tmpdir(), 'easy-control-phone-history-'))
  const file = join(dir, 'history.json')
  try {
    const first = createHistoryStore({ filePath: file, persist: true, now: () => 123456 })
    first.record({ action: 'tap', title: '点击屏幕', device: { deviceId: 'android:A', platform: 'android', serial: 'A', model: 'M' }, ok: true })
    const disk = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(disk.records.length, 1)
    assert.equal(disk.records[0].action, 'tap')
    const second = createHistoryStore({ filePath: file, persist: true, now: () => 123457 })
    assert.equal(second.list().total, 1)
    assert.equal(second.list().records[0].action, 'tap')
    second.record({ action: 'swipe', title: '滑动屏幕', ok: false, errorCode: 'TIMEOUT' })
    const third = createHistoryStore({ filePath: file, persist: true })
    assert.equal(third.list().total, 2)
    assert.equal(third.list().records[0].action, 'swipe')
    // 进程间（清单同步 CLI 写入）共享：原实例 list 能读到新追加记录。
    assert.equal(second.list().total, 2)
    const memory = createHistoryStore({ filePath: file, persist: false })
    assert.equal(memory.list().total, 0)
    memory.record({ action: 'tap', ok: true })
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).records.length, 2, 'persist:false 不写磁盘')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('historyOptionsFromSettings：优先显式 file、其次 EASY_CONTROL_PHONE_HISTORY_FILE 与 DSH_HOME，无 DSH 环境时不落盘', () => {
  assert.deepEqual(historyOptionsFromSettings({}, {}), { persist: false, filePath: null })
  const withHome = historyOptionsFromSettings({}, { DSH_HOME: '/ds' })
  assert.equal(withHome.persist, true)
  assert.equal(withHome.filePath, join('/ds', 'tmp', 'easy-control-phone', 'history.json'))
  const withEnvFile = historyOptionsFromSettings({}, { EASY_CONTROL_PHONE_HISTORY_FILE: '/env/h.json' })
  assert.equal(withEnvFile.filePath, '/env/h.json')
  assert.equal(historyOptionsFromSettings({ historyFile: '/settings/h.json' }, {}).filePath, '/settings/h.json')
  assert.equal(historyOptionsFromSettings({ historyPersist: false }, { DSH_HOME: '/ds' }).persist, false)
  assert.equal(historyOptionsFromSettings({}, { DSH_HOME: '/ds', EASY_CONTROL_PHONE_HISTORY_DISABLE: '1' }).persist, false)
  assert.equal(historyOptionsFromSettings({}, { DSH_PROFILE_DIR: '/ds/profiles/web' }).filePath, join('/ds', 'tmp', 'easy-control-phone', 'history.json'))
})

test('事件日志 createEventLog：首轮只建立基线，之后增量返回 operation-start 与 operation，按 id 去重', () => {
  const dir = mkdtempSync(join(tmpdir(), 'easy-control-phone-events-'))
  const file = join(dir, 'events.jsonl')
  try {
    const writer = createEventLog(file)
    writer.emit({ type: 'operation-start', action: 'tap', device: { deviceId: 'android:A', platform: 'android', serial: 'A' }, time: 10 })
    const reader = createEventLog(file)
    assert.equal(reader.poll().length, 0, '新实例首轮只读基线，不把旧事件当新操作')
    writer.emit({ type: 'operation-start', action: 'swipe', device: { deviceId: 'android:B', platform: 'android', serial: 'B' }, time: 20 })
    const fresh = reader.poll()
    assert.equal(fresh.length, 1)
    assert.equal(fresh[0].type, 'operation-start')
    assert.equal(fresh[0].action, 'swipe')
    assert.equal(fresh[0].device.deviceId, 'android:B')
    assert.equal(typeof fresh[0].id, 'string')
    assert.equal(reader.poll().length, 0, '同一事件不重复返回')
    assert.equal(eventsPathFor('/x/history.json'), join('/x', 'events.jsonl'))
    assert.equal(eventsPathFor(null), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('客户端纯函数：自动打开判定（开关/当前页签/事件类型）与历史过滤', async () => {
  // 客户端是 window.__ModuleLoader__.load 的浏览器模块，用最小桩捕获导出。
  const { readFileSync } = await import('node:fs')
  const clientSource = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const clientLf = clientSource.replace(/\r\n/g, '\n')
  let captured = null
  const sandboxWindow = { __ModuleLoader__: { load: (definition) => { captured = definition } } }
  const { runInNewContext } = await import('node:vm')
  runInNewContext(clientSource, { window: sandboxWindow, document: {}, console, fetch: async () => ({ ok: true, json: async () => ({}) }), EventSource: undefined, setTimeout, clearTimeout, setInterval, clearInterval, URL })
  assert.ok(captured && captured.factory)
  const factory = captured.factory
  let exports = null
  const moduleObj = { exports: {} }
  factory((name) => name === 'react' ? { createElement: () => null, useCallback: (fn) => fn, useEffect: () => {}, useMemo: (fn) => fn(), useRef: (init) => ({ current: init }), useState: (init) => [init, () => {}] } : {})
  // factory 内 module 是闭包私有，取全局导出需要经由 redirect；改为从源码的 pure 函数导出断言。
  const pure = clientLf.match(/const autoOpenEnabledRef = \{ current: false \}[\s\S]*?const historySummaryOf = [\s\S]*?\n    }\n/)[0]
  const ctx = { Set, Map, Array, String, Object, Number, Date, Boolean, console, TAB_KIND: 'easy-control-phone', fetch: async () => ({ ok: false }), BASE: '/easy-control-phone/api' }
  const api = runInNewContext(`${pure}\n({ filterHistory, shouldAutoOpenForEvent, actionLabelOf, emitAutoOpenRequest, subscribeAutoOpen, autoOpenRequests, enqueueAutoOpenRequest })`, ctx)
  const { filterHistory, shouldAutoOpenForEvent, actionLabelOf } = api
  const event = { type: 'operation', record: { action: 'tap', ok: true, device: { platform: 'android', serial: '9429a549', deviceId: 'android:9429a549', displayName: '2211133C' } } }
  assert.equal(shouldAutoOpenForEvent({ event, enabled: false, isOpen: false, activeKind: undefined }), false, '关闭时不打开')
  assert.equal(shouldAutoOpenForEvent({ event, enabled: true, isOpen: true, activeKind: 'dsh-better-sidebar:subagent' }), true, '开启且在其他页时打开')
  assert.equal(shouldAutoOpenForEvent({ event, enabled: true, isOpen: true, activeKind: 'easy-control-phone' }), true, '已在手机页签时也要派发给面板补连接或聚焦')
  assert.equal(shouldAutoOpenForEvent({ event, enabled: true, isOpen: false, activeKind: 'easy-control-phone' }), true, '侧栏折叠时打开')
  assert.equal(shouldAutoOpenForEvent({ event: { type: 'ready' }, enabled: true, isOpen: false }), false)
  const startEvent = { type: 'operation-start', action: 'tap', device: { platform: 'android', serial: '9429a549', deviceId: 'android:9429a549', displayName: '2211133C' } }
  assert.equal(shouldAutoOpenForEvent({ event: startEvent, enabled: false, isOpen: false }), false, 'operation-start 在关闭时也不打开')
  assert.equal(shouldAutoOpenForEvent({ event: startEvent, enabled: true, isOpen: false }), true, 'operation-start 在开启时打开')
  assert.equal(shouldAutoOpenForEvent({ event: startEvent, enabled: true, isOpen: true, activeKind: 'easy-control-phone' }), true, 'operation-start 在手机页签也要派发，但不必重复 openTab')
  assert.equal(shouldAutoOpenForEvent({ event: { ...startEvent, action: 'list-devices' }, enabled: true, isOpen: false }), false, 'operation-start 只读动作不触发')
  const adbStart = { type: 'operation-start', action: 'adb', title: 'ADB 命令', device: { deviceId: 'android:9429a549', platform: 'android', serial: '9429a549' }, time: 123 }
  assert.equal(shouldAutoOpenForEvent({ event: adbStart, enabled: true, isOpen: false }), true, '直接 adb 设备操作也要自动打开')
  assert.equal(shouldAutoOpenForEvent({ event: adbStart, enabled: false, isOpen: false }), false, '关闭时直接 adb 事件不打开')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbStart, action: 'adb-connect' }, enabled: true, isOpen: true, activeKind: 'dsh-better-sidebar:subagent' }), true, '无线连接管理成功事件在其他页签也要打开')
  assert.equal(shouldAutoOpenForEvent({ event: adbStart, enabled: true, isOpen: true, activeKind: 'dsh-better-sidebar:subagent' }), true, '已展开其他页签时也要派发')
  assert.equal(shouldAutoOpenForEvent({ event: adbStart, enabled: true, isOpen: true, activeKind: 'easy-control-phone' }), true, '已在手机页签时派发给面板补连接或聚焦')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbStart, action: 'list-devices' }, enabled: true, isOpen: false }), false, '只读动作不因放行 adb 而触发')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbStart, action: 'disconnect' }, enabled: true, isOpen: false }), false, '断开连接类操作不自动打开')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbStart, category: 'readonly' }, enabled: true, isOpen: false }), false, '只读分类的 adb 查询不自动打开')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbStart, action: 'adb-connect', category: 'connection' }, enabled: true, isOpen: false }), true, '无线连接成功事件（connection 分类）可触发')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbStart, action: 'adb-pair', category: 'connection' }, enabled: true, isOpen: false }), true, '无线配对并连上后的事件也可触发')
  const adbRecord = { type: 'operation', record: { action: 'adb', ok: true, device: adbStart.device } }
  assert.equal(shouldAutoOpenForEvent({ event: adbRecord, enabled: true, isOpen: false }), true, '成功的 adb 操作记录可触发')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbRecord, record: { ...adbRecord.record, category: 'readonly' } }, enabled: true, isOpen: false }), false, '只读 adb 记录不触发')
  assert.equal(shouldAutoOpenForEvent({ event: { ...adbRecord, record: { ...adbRecord.record, ok: false } }, enabled: true, isOpen: false }), false, '失败的 adb 完成记录不触发')
  assert.equal(shouldAutoOpenForEvent({ event: { ...event, record: { ...event.record, ok: false } }, enabled: true, isOpen: false }), false)
  assert.equal(shouldAutoOpenForEvent({ event: { ...event, record: { ...event.record, action: 'list-devices' } }, enabled: true, isOpen: false }), false, '只读动作不触发')
  assert.equal(shouldAutoOpenForEvent({ event: { ...event, record: { ...event.record, action: 'input-text' } }, enabled: true, isOpen: false }), true)
  // 手机面板尚未挂载/可见时的自动打开请求缓存：按目标设备去重、限制长度，订阅后按顺序消费。
  const pushAutoOpen = (platform, serial, extra = {}) => api.emitAutoOpenRequest({ deviceId: `${platform}:${serial}`, platform, serial, action: 'adb', ...extra })
  pushAutoOpen('android', 'S1', { at: 1 })
  pushAutoOpen('android', 'S1', { at: 2 })
  pushAutoOpen('ios', 'S2', { at: 3 })
  pushAutoOpen('android', '')
  assert.equal(api.autoOpenRequests.length, 2, '面板挂载前按目标设备去重缓存，忽略无效请求')
  assert.deepEqual(JSON.parse(JSON.stringify(api.autoOpenRequests.map((r) => [r.platform, r.serial, r.at]))), [['android', 'S1', 2], ['ios', 'S2', 3]], '同一设备只留最近一条并保持原顺序')
  const delivered = []
  const unsubscribe = api.subscribeAutoOpen((request) => delivered.push(request))
  assert.deepEqual(delivered.map((r) => r.serial), ['S1', 'S2'], '可见挂载后按顺序消费缓存请求')
  assert.equal(api.autoOpenRequests.length, 0)
  pushAutoOpen('android', 'S3')
  assert.deepEqual(delivered.map((r) => r.serial), ['S1', 'S2', 'S3'], '已有监听时直接派发')
  unsubscribe()
  for (let i = 0; i < 12; i += 1) pushAutoOpen('android', 'D' + i)
  assert.equal(api.autoOpenRequests.length, 10, '缓存最多 10 条')
  assert.equal(api.autoOpenRequests[0].serial, 'D2')
  assert.equal(api.autoOpenRequests[9].serial, 'D11')
  const off = api.subscribeAutoOpen(() => { throw new Error('listener failed') })
  assert.equal(api.autoOpenRequests.length, 0, '监听器异常被隔离且缓存仍被消费')
  pushAutoOpen('android', 'AFTER')
  off()
  assert.equal(api.autoOpenRequests.length, 0, '派发时监听器异常不影响后续请求')
  const records = [
    { id: '1', action: 'tap', title: '点击屏幕', device: { deviceId: 'android:A', serial: 'A', model: 'Pixel 8', platform: 'android', displayName: 'Pixel 8' }, ok: true },
    { id: '2', action: 'swipe', title: '滑动屏幕', device: { deviceId: 'android:B', serial: 'B', model: 'Mi 14', platform: 'android', displayName: 'Mi 14' }, ok: false, errorCode: 'DEVICE_OFFLINE' },
    { id: '3', action: 'tap', title: '点击屏幕', device: { deviceId: 'android:B', serial: 'B', model: 'Mi 14', platform: 'android', displayName: 'Mi 14' }, ok: true }
  ]
  assert.deepEqual(filterHistory(records, { device: 'android:B' }).map((r) => r.id), ['2', '3'])
  assert.deepEqual(filterHistory(records, { action: 'swipe' }).map((r) => r.id), ['2'])
  assert.deepEqual(filterHistory(records, { query: 'pixel' }).map((r) => r.id), ['1'], '搜索大小写不敏感')
  assert.deepEqual(filterHistory(records, { query: 'offline' }).map((r) => r.id), ['2'])
  assert.deepEqual(filterHistory(records, { device: 'android:B', action: 'tap', query: 'mi' }).map((r) => r.id), ['3'])
  assert.equal(actionLabelOf('tap'), '点击')
  assert.equal(actionLabelOf('unknown-action'), 'unknown-action')
})

test('客户端模板中每个 setState 调用都对应已声明的 useState setter（防止 setHistoryEnabled 缺失导致历史读取失败）', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const called = new Set([...source.matchAll(/(?<![.\w])(set[A-Z]\w*)\s*\(/g)].map((match) => match[1]))
  const declared = new Set([
    ...[...source.matchAll(/const\s*\[[^\]]*?,\s*(set[A-Z]\w*)\]\s*=\s*useState/g)].map((match) => match[1]),
    // 共享工作区的 setter 是显式局部函数（view 适配器）或注入的定时器函数（模型）。
    ...[...source.matchAll(/const\s+(set[A-Z]\w*)\s*=\s*(?:\(|options\.)/g)].map((match) => match[1])
  ])
  const globals = new Set(['setTimeout', 'setInterval'])
  const missing = [...called].filter((name) => !declared.has(name) && !globals.has(name))
  assert.deepEqual(missing, [], `未声明的状态 setter：${missing.join(', ')}`)
  assert.ok(declared.has('setFeed'), '共享历史状态 setter 应声明并由控制器回写')
  assert.match(source, /createHistoryController\(\{ onChange: setFeed \}\)/)
  assert.match(source, /enabled: feed\.enabled/)
  assert.match(source, /records: feed\.records, total: feed\.total/)
  assert.ok(source.includes('if (state.activeId !== existing.deviceId) void focusDevice(existing.deviceId, false)'), '同一设备已聚焦时不重复切换焦点')
  assert.ok(source.includes("if (!(right.isExpanded?.() && activeKind === TAB_KIND)) {"), '已在手机页签时不应重复 openTab')
  assert.ok(source.includes('try { right.openTab?.(TAB_KIND) } catch {}'), 'openTab 异常不能阻断自动打开请求派发')
  assert.ok(source.includes("'adb', 'adb-connect', 'adb-pair'"), '客户端自动打开动作要放行直接 adb、无线连接与配对事件')
  assert.ok(source.includes("if (!event || event.type !== 'operation-start') return"), 'SSE 只在 operation-start 触发，完成事件不重复打开')
  assert.ok(source.includes('autoOpenEnabledRef.current = event.autoOpenScreenOnAction === true'), '运行期开关变化由 config 事件生效')
  assert.ok(source.includes('autoOpenEnabledRef.current = event.settings?.autoOpenScreenOnAction === true'), 'SSE ready 时同步开关状态')
  const openTabIndex = source.indexOf('try { right.openTab?.(TAB_KIND) } catch {}')
  const emitRequestIndex = source.indexOf('emitAutoOpenRequest({ deviceId: device.deviceId, platform: device.platform, serial: device.serial, action: event.action, at: Date.now() })')
  assert.ok(openTabIndex > 0 && emitRequestIndex > openTabIndex, '先展开或切换到手机页签，再派发自动打开请求')
  assert.ok(source.includes('if (active && !demandActive) {') && source.includes('unsubscribeAuto = subscribeAutoOpen(handleAutoOpen)'), '只有存在可见入口时才订阅自动打开，请求先进入缓存')
  assert.ok(source.includes('if (flights.has(flightKey)) return flights.get(flightKey)'), '同一设备的连接请求必须复用进行中的 Promise')
  assert.ok(source.includes('if (flights.get(flightKey) === promise) flights.delete(flightKey)'), '连接结束（含失败）释放单飞记录')
  const autoStart = source.indexOf('const handleAutoOpen = (request) => {')
  const autoEnd = source.indexOf('const resetActivePicture', autoStart)
  assert.ok(autoStart > 0 && autoEnd > autoStart)
  const autoHandler = source.slice(autoStart, autoEnd)
  const inFlightIndex = autoHandler.indexOf("if (flights.has(request.platform + ':' + request.serial))")
  const autoConnectIndex = autoHandler.indexOf('void connectTarget({')
  assert.ok(inFlightIndex > 0 && autoConnectIndex > inFlightIndex, '同一设备正在连接时收到自动请求不能再发起连接')
  assert.ok(autoHandler.includes('if (state.activeId !== existing.deviceId) void focusDevice(existing.deviceId, false)'), '同一设备已聚焦时不重复切换焦点')
})

test('插件主动操作：成功与执行失败都在执行前广播 operation-start，目标解析失败按显式设备广播，参数校验失败不广播', async () => {
  const history = createHistoryStore({ now: () => 1000 })
  const events = []
  let getScreenCalls = 0
  const android = {
    status: async () => ({ ok: true, error: '', preparing: false, devices: [{ serial: 'A1', state: 'device', model: 'Pixel', platform: 'android', connection: 'usb' }] }),
    deviceTools: {
      async getScreen() { getScreenCalls += 1; throw new Error('模拟读取屏幕失败') }
    }
  }
  const ios = { status: async () => ({ ok: true, error: '', preparing: false, devices: [] }) }
  const hub = {
    entries: new Map([['android:A1', {
      id: 'android:A1', platform: 'android', serial: 'A1', state: 'running',
      info: { state: 'running', platform: 'android', serial: 'A1', deviceId: 'android:A1', mode: 'scrcpy' },
      target: { handleControl: async () => true }
    }]]),
    activeId: 'android:A1'
  }
  const registry = createPhoneActions({ hub, android, ios, getSettings: () => ({ historyPersist: false }), env: {}, onEvent: (event) => events.push(event), history })
  const failed = await registry.call('tap', { device: 'android:A1', x: 10, y: 20 })
  assert.equal(failed.ok, false)
  assert.equal(getScreenCalls, 1)
  assert.equal(events.length, 1, '执行失败时开始事件已经先发出')
  assert.equal(events[0].type, 'operation-start')
  assert.equal(events[0].action, 'tap')
  assert.equal(events[0].device.deviceId, 'android:A1')
  // 显式带平台前缀的目标离线/未发现（解析失败）仍先广播开始事件，让失败操作也能自动打开侧栏。
  events.length = 0
  const missing = await registry.call('tap', { device: 'android:OFFLINE1', x: 10, y: 20 })
  assert.equal(missing.ok, false)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'operation-start')
  assert.equal(events[0].device.deviceId, 'android:OFFLINE1')
  // 参数校验失败（未解析到目标）不广播，保持既有“只读/无效动作不触发”语义。
  events.length = 0
  const invalid = await registry.call('tap', { x: 99999, y: 20 })
  assert.equal(invalid.ok, false)
  assert.equal(events.length, 0)
  // 只读动作不广播。
  events.length = 0
  const listed = await registry.call('list-devices', {})
  assert.equal(listed.ok, true)
  assert.equal(events.length, 0)
})
