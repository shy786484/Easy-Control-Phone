// 宿主插件回归：投屏配置、旧路由兼容、skill provider 注册与 SessionHub 显式路由。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isIPv4 } from 'node:net'
import { runInNewContext } from 'node:vm'
import { installSkillProvider } from '../lib/skill-provider.js'
import { SessionHub, HubError } from '../lib/core/session-hub.js'
import { createPhoneActions } from '../lib/phone/actions.js'
import { createEventLog, createHistoryStore, eventsPathFor, historyOptionsFromSettings } from '../lib/phone/history.js'
import * as adbAudit from '../lib/phone/adb-audit.js'

const flush = () => new Promise((resolve) => setImmediate(resolve))
// 每次宿主测试使用独立临时 DSH_HOME，绝不读写真实用户历史/事件文件。
const testHome = mkdtempSync(join(tmpdir(), 'easy-control-phone-host-'))
test.after(() => { try { rmSync(testHome, { recursive: true, force: true }) } catch {} })

class FakeTarget extends EventEmitter {
  constructor(platform, serial, mode = 'scrcpy') {
    super()
    this.platform = platform
    this.serial = serial
    this.mode = mode
    this.messages = []
    this.stopCalls = 0
    this.stopped = false
  }
  async handleControl(message) { this.messages.push(message); return message.type !== 'ignored' }
  keepalive() {}
  requestKeyframe() {}
  async stop() { this.stopCalls += 1; if (this.stopped) return; this.stopped = true; this.emit('close') }
}

function createFakeProvider(platform, { canRecover = false } = {}) {
  const provider = {
    platform, starts: [], targets: [], canRecover,
    async status() { return { ok: true, devices: [] } },
    async canRecoverWireless() { return provider.canRecover },
    async startSession(params) {
      const target = new FakeTarget(platform, params.serial, params.mode)
      provider.starts.push(params.serial)
      provider.targets.push(target)
      params.wire(target, params.mode ?? 'scrcpy')
      target.emit('ready', { deviceName: `${platform}-${params.serial}`, screen: { width: 1080, height: 2400 } })
      return { session: target, info: { deviceName: target.deviceName, screen: target.screen } }
    }
  }
  return provider
}

function setupHub(options = {}) {
  const android = createFakeProvider('android', options)
  const ios = createFakeProvider('ios', options)
  const hub = new SessionHub({ providers: { android, ios }, autoTimers: false, warn: () => {}, log: () => {}, now: () => 1000 })
  return { hub, android, ios }
}

test('SessionHub.connect({activate:false}) 绝不占用 activeId；显式 activate/control 旧语义不变', async () => {
  const { hub, android } = setupHub()
  const info = await hub.connect({ platform: 'android', serial: 'BG-1', activate: false })
  assert.equal(info.deviceId, 'android:BG-1')
  assert.equal(hub.activeId, null)
  assert.equal(hub.entries.get('android:BG-1').state, 'running')
  assert.equal(hub.snapshot().session.state, 'idle')
  await assert.rejects(() => hub.control(null, { type: 'key', key: 'HOME' }), (error) => error instanceof HubError && error.status === 409)
  const bgTarget = android.targets[0]
  assert.equal(await hub.dispatch('android:BG-1', { type: 'key', key: 'HOME' }), true)
  assert.equal(bgTarget.messages.length, 1)
  assert.equal(hub.activeId, null)
  hub.activate('android:BG-1')
  assert.equal(hub.activeId, 'android:BG-1')
  assert.equal(await hub.control(null, { type: 'key', key: 'BACK' }), true)
  await hub.dispose()
})

test('普通 connect 仍自动成为焦点；activate:false 的第二台设备不抢焦点；dispatch 按 deviceId 直达且不改 activeId', async () => {
  const { hub, android } = setupHub()
  const firstInfo = await hub.connect({ platform: 'android', serial: 'A', activate: true })
  assert.equal(firstInfo.deviceId, 'android:A')
  assert.equal(hub.activeId, 'android:A')
  const aTarget = android.targets[0]
  const secondInfo = await hub.connect({ platform: 'android', serial: 'B', activate: false })
  assert.equal(secondInfo.deviceId, 'android:B')
  assert.equal(hub.activeId, 'android:A')
  assert.equal(hub.snapshot().sessions.length, 2)
  const bTarget = android.targets[1]
  assert.equal(await hub.dispatch('android:B', { type: 'key', key: 'HOME' }), true)
  assert.deepEqual(bTarget.messages, [{ type: 'key', key: 'HOME' }])
  assert.equal(aTarget.messages.length, 0)
  assert.equal(hub.activeId, 'android:A')
  await assert.rejects(() => hub.control('android:B', { type: 'key', key: 'BACK' }), (error) => error instanceof HubError && error.status === 409)
  assert.equal(bTarget.messages.length, 1)
  assert.equal(await hub.control(null, { type: 'key', key: 'APP_SWITCH' }), true)
  assert.deepEqual(aTarget.messages, [{ type: 'key', key: 'APP_SWITCH' }])
  hub.activate('android:B')
  assert.equal(await hub.dispatch('android:A', { type: 'key', key: 'BACK' }), true)
  assert.equal(aTarget.messages.length, 2)
  assert.equal(hub.activeId, 'android:B')
  bTarget.handleControl = async () => false
  assert.equal(await hub.dispatch('android:B', { type: 'key', key: 'BACK' }), false)
  await assert.rejects(() => hub.dispatch('android:missing', { type: 'key', key: 'HOME' }), (error) => error instanceof HubError && error.status === 404)
  await assert.rejects(() => hub.dispatch(null, { type: 'key', key: 'HOME' }), (error) => error instanceof HubError && error.status === 404)
  await hub.disconnect({ deviceId: 'android:B' })
  await assert.rejects(() => hub.dispatch('android:B', { type: 'key', key: 'HOME' }), (error) => error instanceof HubError && error.status === 404)
  await hub.dispose()
})

test('activate:false 的无线会话自动恢复后仍不占用 activeId', async () => {
  const { hub, android } = setupHub({ canRecover: true })
  const serial = '192.168.50.10:5555'
  await hub.connect({ platform: 'android', serial, activate: false })
  assert.equal(hub.activeId, null)
  const first = android.targets[0]
  first.emit('error', new Error('无线连接中断'))
  assert.equal(hub.entries.get(`android:${serial}`).state, 'recovering')
  assert.equal(hub.activeId, null)
  await hub.recoverTick()
  assert.equal(android.targets.length, 2)
  const entry = hub.entries.get(`android:${serial}`)
  assert.equal(entry.state, 'running')
  assert.equal(hub.activeId, null)
  const second = android.targets[1]
  assert.equal(await hub.dispatch(entry.id, { type: 'key', key: 'HOME' }), true)
  assert.equal(second.messages.length, 1)
  assert.equal(hub.activeId, null)
  await hub.dispose()
})

test('宿主 apply 注册规范路由与 skill provider：Config 仅保留投屏字段、settings 兼容、可清理', async () => {
  const coreHttp = await import('../lib/core/http.js')
  const coreHub = await import('../lib/core/session-hub.js')
  const indexUrl = new URL('../lib/index.js', import.meta.url)
  const source = readFileSync(indexUrl, 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/^import .*\n/gm, '')
    .replace(/^export /gm, '')
    .replaceAll('import.meta.url', 'entry')
  const canonicalPaths = [
    '/easy-control-phone/api/status', '/easy-control-phone/api/connect', '/easy-control-phone/api/disconnect',
    '/easy-control-phone/api/activate', '/easy-control-phone/api/select', '/easy-control-phone/api/control',
    '/easy-control-phone/api/adb/connect', '/easy-control-phone/api/adb/tcpip', '/easy-control-phone/api/adb/pair',
    '/easy-control-phone/api/adb/disconnect', '/easy-control-phone/api/stream',
    '/easy-control-phone/api/history', '/easy-control-phone/api/events',
    '/easy-control-phone/api/history/manual',
    '/easy-control-phone/api/config',
    '/easy-control-phone/audio-worklet.js', '/easy-control-phone/engine-worker.js'
  ]

  function runHost(config, providerExtras = {}) {
    let configShape = null
    function schema(kind, extra = {}) {
      const node = { kind, ...extra }
      for (const method of ['step', 'min', 'max']) node[method] = () => node
      node.default = (value) => { node.defaultValue = value; return node }
      node.description = (text) => { node.description = text; return node }
      node.volatile = () => { node.volatile = true; return node }
      return node
    }
    const z = {
      string: () => schema('string'), number: () => schema('number'), boolean: () => schema('boolean'),
      const: (value) => schema('const', { value }), union: (...options) => schema('union', { options }),
      array: (inner) => schema('array', { inner }), object: (shape) => { configShape = shape; return schema('object', { shape }) }
    }
    const registered = new Map()
    const disposed = []
    const injectCalls = []
    let cleanup = null
    let skillCleanup = null
    let settingsCleanup = null
    let settingsConfigure = null
    const settingsPages = []
    let loaderEntry = null
    let provider = null
    let getSettingsFromAndroid = null
    const warnings = []
    const hooks = new Map()
    const registerHook = (event, handler) => { const list = hooks.get(event) ?? []; list.push(handler); hooks.set(event, list); return () => { const current = hooks.get(event) ?? []; const index = current.indexOf(handler); if (index >= 0) current.splice(index, 1) } }
    const providerCalls = { android: 0, ios: 0 }
    // 使用临时目录作为 DSH_HOME，避免测试读写真实用户的历史文件；记录宿主轮询定时器回调以便驱动事件。
    const fakeProcess = { env: { DSH_HOME: testHome }, argv: [], platform: process.platform }
    const intervals = []
    const context = {
      ...coreHttp, ...coreHub, installSkillProvider, entry: indexUrl, URL, readFileSync, existsSync, join, process: fakeProcess, isIPv4, z,
      ...adbAudit,
      createPhoneActions,
      createHistoryStore,
      historyOptionsFromSettings,
      createEventLog,
      eventsPathFor,
      on: registerHook,
      createAndroidProvider: ({ getSettings }) => { providerCalls.android += 1; getSettingsFromAndroid = getSettings; return { binary: 'adb-stub', status: async () => ({ ok: true, version: 'stub', devices: [] }), ...providerExtras } },
      createIosProvider: () => { providerCalls.ios += 1; return { status: async () => ({ ok: true, devices: [] }) } },
      queryUsbmuxDevices: async () => ({ ok: true, devices: [] }), clearInterval() {}, setInterval(fn, ms) { intervals.push({ fn, ms }); return { unref() {} } }
    }
    const loaded = runInNewContext(`${source}\n({ apply, Config, normalizeMaxSize })`, context)
    const skills = { registerProvider: (factory) => { provider = factory({}); return () => { provider = null } } }
    const ctxFiber = {}
    const ctx = {
      fiber: ctxFiber,
      on: registerHook,
      logger: { info() {}, warn: (message) => warnings.push(String(message)) },
      effect: (callback) => { cleanup = callback() },
      loader: { entries: () => [loaderEntry ?? { options: { id: 'easy-control-phone' }, fiber: ctxFiber }] },
      inject: (deps, callback) => {
        injectCalls.push([...deps])
        if (deps.includes('settings')) {
          callback({ settings: { configure: (value, owner) => { settingsConfigure = { value, owner }; settingsPages.push(value) } }, effect: (callback) => { settingsCleanup = callback(); return settingsCleanup } })
          return
        }
        callback({ skills, effect: (callback) => { skillCleanup = callback(); return skillCleanup } })
      },
      webServer: { register: ({ kind, path, handler }) => { if (registered.has(path)) throw new Error(`duplicate exact route: ${path}`); registered.set(path, { kind, handler }); return () => { disposed.push(path); registered.delete(path) } } }
    }
    loaded.apply(ctx, config)
    const tick = () => { for (const entry of intervals) if (entry.ms === 1000) entry.fn() }
    return { loaded, configShape: () => configShape, registered, disposed, injectCalls, warnings, providerCalls, getSettings: getSettingsFromAndroid, getProvider: () => provider, settingsPages, tick, intervals, hooks, cleanup: () => cleanup?.(), cleanupSkill: () => skillCleanup?.(), cleanupSettings: () => settingsCleanup?.() }
  }

  const enabled = runHost({})
  assert.deepEqual(enabled.warnings, [])
  const shape = enabled.configShape()
  assert.deepEqual(Object.keys(shape), ['adbPath', 'mode', 'maxSize', 'maxFps', 'videoBitRate', 'audio', 'iosWirelessHost', 'screencapIntervalMs', 'serverJar', 'autoOpenScreenOnAction', 'showLeftEntry'])
  assert.equal(shape.adbPath.defaultValue, '')
  assert.equal(shape.mode.defaultValue, 'auto')
  assert.equal(shape.maxSize.defaultValue, 1280)
  assert.equal(shape.maxFps.defaultValue, 60)
  assert.equal(shape.videoBitRate.defaultValue, 8_000_000)
  assert.equal(shape.audio.defaultValue, true)
  assert.equal(shape.iosWirelessHost.defaultValue, '')
  assert.equal(shape.screencapIntervalMs.defaultValue, 260)
  assert.equal(shape.serverJar.defaultValue, '')
  assert.equal(shape.autoOpenScreenOnAction.defaultValue, false)
  assert.equal(shape.showLeftEntry.defaultValue, true)
  assert.equal(enabled.loaded.normalizeMaxSize(0), 0)
  assert.equal(enabled.loaded.normalizeMaxSize(720), 720)
  assert.equal(enabled.loaded.normalizeMaxSize(1080), 1080)
  assert.equal(enabled.loaded.normalizeMaxSize(1600), 1600)
  assert.equal(enabled.loaded.normalizeMaxSize(100), 240)
  assert.equal(enabled.loaded.normalizeMaxSize(5000), 2048)
  assert.equal(enabled.loaded.normalizeMaxSize(undefined), undefined)
  const settings = enabled.getSettings()
  assert.equal(settings.adbPath, '')
  assert.equal(settings.mode, 'auto')
  assert.equal(settings.maxSize, 1280)
  assert.equal(settings.maxFps, 60)
  assert.equal(settings.videoBitRate, 8_000_000)
  assert.equal(settings.audio, true)
  assert.equal(settings.screencapIntervalMs, 260)
  assert.equal(settings.serverJar, '')
  assert.equal(settings.iosWirelessHost, '')
  assert.equal(settings.autoOpenScreenOnAction, false)
  assert.equal(settings.showLeftEntry, true)
  assert.deepEqual(enabled.providerCalls, { android: 1, ios: 1 })
  for (const path of canonicalPaths) assert.ok(enabled.registered.has(path), `缺少规范路由 ${path}`)
  assert.equal(enabled.registered.size, canonicalPaths.length)
  assert.ok(enabled.injectCalls.some((deps) => deps.length === 1 && deps[0] === 'skills'))
  assert.ok(enabled.injectCalls.some((deps) => deps.length === 1 && deps[0] === 'settings'))
  assert.equal(enabled.settingsPages.length, 1)
  assert.equal(enabled.settingsPages[0]?.auto, false, '自带设置页，关闭自动生成表单')

  // /history 与 /events：开关关闭时只读请求正常但不广播操作事件；开启后由事件日志驱动 operation-start 广播。
  const callRoute = async (host, method, rawUrl, body) => {
    const path = rawUrl.split('?')[0]
    const handler = host.registered.get(path)?.handler
    assert.equal(typeof handler, 'function', `缺少路由处理器 ${path}`)
    const listeners = {}
    let status = 0
    const response = {
      headersSent: false, writeHead(code) { status = code; this.headersSent = true },
      write(chunk) { this.body = (this.body ?? '') + chunk }, end(value) { this.body = (this.body ?? '') + (value ?? '') }, on(event, fn) { (listeners[event] ??= []).push(fn) }, once(event, fn) { (listeners[event] ??= []).push(fn) },
    }
    const request = { method, url: rawUrl, headers: { host: '127.0.0.1:51507', origin: 'http://127.0.0.1:51507' }, socket: { remoteAddress: '127.0.0.1' }, on(event, fn) { (listeners[event] ??= []).push(fn) }, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)) } }
    await handler(request, response)
    return { status, headers: response.headers, body: response.body, response }
  }
  // 预置历史文件（模拟 CLI 进程写入）：验证 /history 的筛选与搜索生效。
  const historyForTest = createHistoryStore({ filePath: join(testHome, 'tmp', 'easy-control-phone', 'history.json'), persist: true, now: () => 500 })
  historyForTest.record({ action: 'tap', title: '点击屏幕', device: { deviceId: 'android:A', platform: 'android', serial: 'A', model: 'Pixel 8' }, ok: true })
  historyForTest.record({ action: 'swipe', title: '滑动屏幕', device: { deviceId: 'android:B', platform: 'android', serial: 'B', model: 'Mi 14' }, ok: false, errorCode: 'DEVICE_OFFLINE' })
  historyForTest.record({ action: 'tap', title: '点击屏幕', device: { deviceId: 'android:B', platform: 'android', serial: 'B', model: 'Mi 14' }, ok: true })
  const allHistory = JSON.parse(await (async () => {
    const handler = enabled.registered.get('/easy-control-phone/api/history').handler
    let payload = ''
    const res = { headersSent: false, writeHead() { this.headersSent = true }, end(value) { payload = value }, on() {} }
    await handler({ method: 'GET', url: '/easy-control-phone/api/history', headers: { host: '127.0.0.1:51507', origin: 'http://127.0.0.1:51507' }, socket: { remoteAddress: '127.0.0.1' }, on() {} }, res)
    return payload
  })())
  assert.equal(allHistory.ok, true)
  assert.equal(allHistory.total, 3)
  const filteredHistory = JSON.parse(await (async () => {
    const handler = enabled.registered.get('/easy-control-phone/api/history').handler
    let payload = ''
    const res = { headersSent: false, writeHead() { this.headersSent = true }, end(value) { payload = value }, on() {} }
    await handler({ method: 'GET', url: '/easy-control-phone/api/history?device=android:B&action=tap&q=mi', headers: { host: '127.0.0.1:51507', origin: 'http://127.0.0.1:51507' }, socket: { remoteAddress: '127.0.0.1' }, on() {} }, res)
    return payload
  })())
  assert.equal(filteredHistory.total, 1, 'device+action+q 组合筛选命中 1 条')
  assert.equal(filteredHistory.records[0].device.deviceId, 'android:B')
  assert.equal(filteredHistory.records[0].action, 'tap')
  const failedHistory = JSON.parse(await (async () => {
    const handler = enabled.registered.get('/easy-control-phone/api/history').handler
    let payload = ''
    const res = { headersSent: false, writeHead() { this.headersSent = true }, end(value) { payload = value }, on() {} }
    await handler({ method: 'GET', url: '/easy-control-phone/api/history?ok=false', headers: { host: '127.0.0.1:51507', origin: 'http://127.0.0.1:51507' }, socket: { remoteAddress: '127.0.0.1' }, on() {} }, res)
    return payload
  })())
  assert.equal(failedHistory.total, 1)
  assert.equal(failedHistory.records[0].errorCode, 'DEVICE_OFFLINE')
  // 手动投屏操作由客户端上报：校验受控动作、补设备信息并写入共享历史。
  const manualResponse = await callRoute(enabled, 'POST', '/easy-control-phone/api/history/manual', {
    action: 'tap', title: '点击', summary: '点击 (540, 1200)', deviceId: 'android:9429a549', ok: true, startedAt: Date.now() - 15, finishedAt: Date.now()
  })
  assert.equal(manualResponse.status, 200)
  const manualBody = JSON.parse(manualResponse.body)
  assert.equal(manualBody.ok, true)
  assert.equal(manualBody.record.source, 'manual')
  assert.equal(manualBody.record.category, 'operation')
  assert.equal(manualBody.record.action, 'tap')
  assert.equal(manualBody.record.device.deviceId, 'android:9429a549')
  assert.equal(manualBody.record.device.serial, '9429a549')
  const manualHistory = JSON.parse((await callRoute(enabled, 'GET', '/easy-control-phone/api/history?source=manual&category=operation&q=540')).body)
  assert.equal(manualHistory.total, 1)
  assert.equal(manualHistory.records[0].summary, '点击 (540, 1200)')
  const rejectedManual = await callRoute(enabled, 'POST', '/easy-control-phone/api/history/manual', { action: 'not-allowed', deviceId: 'android:9429a549', ok: true })
  assert.equal(rejectedManual.status, 400)
  const missingDevice = await callRoute(enabled, 'POST', '/easy-control-phone/api/history/manual', { action: 'tap', summary: '点击 (1, 2)', ok: true })
  assert.equal(missingDevice.status, 400)
  // 插件界面的连接/断开路由也要写入操作历史，来源为插件；本夹具的 android provider 不支持建会话，因此连接失败要如实记录。
  const connectResponse = await callRoute(enabled, 'POST', '/easy-control-phone/api/connect', { platform: 'android', serial: 'C1', mode: 'screencap', maxSize: 720 })
  assert.equal(connectResponse.status, 400, String(connectResponse.body))
  const connectHistory = JSON.parse((await callRoute(enabled, 'GET', '/easy-control-phone/api/history?action=connect&source=plugin')).body)
  assert.equal(connectHistory.total, 1)
  assert.equal(connectHistory.records[0].title, '连接设备')
  assert.equal(connectHistory.records[0].summary, '连接 Android C1')
  assert.equal(connectHistory.records[0].category, 'operation')
  assert.equal(connectHistory.records[0].ok, false)
  assert.equal(connectHistory.records[0].errorCode, 'ROUTE_FAILED')
  assert.equal(connectHistory.records[0].device.deviceId, 'android:C1')
  const disconnectResponse = await callRoute(enabled, 'POST', '/easy-control-phone/api/disconnect', { deviceId: 'android:C1' })
  assert.equal(disconnectResponse.status, 200)
  const disconnectHistory = JSON.parse((await callRoute(enabled, 'GET', '/easy-control-phone/api/history?action=disconnect&source=plugin')).body)
  assert.equal(disconnectHistory.total, 1)
  assert.equal(disconnectHistory.records[0].summary, '断开连接 android:C1')
  assert.equal(disconnectHistory.records[0].ok, true)
  // 事件日志位于 testHome/tmp/easy-control-phone/events.jsonl；用与运行时相同的 createEventLog 写入新操作。
  const eventLog = createEventLog(eventsPathFor(join(testHome, 'tmp', 'easy-control-phone', 'history.json')))
  // 开关关闭：SSE 连接收到 ready(关闭)，新操作事件写入后轮询不广播 operation-start。
  enabled.tick()
  const sseClosed = await callRoute(enabled, 'GET', '/easy-control-phone/api/events')
  assert.equal(sseClosed.status, 200)
  assert.match(String(sseClosed.response.body), /"type":"ready"/)
  assert.match(String(sseClosed.response.body), /"autoOpenScreenOnAction":false/)
  eventLog.emit({ type: 'operation-start', action: 'swipe', title: '滑动屏幕', device: { deviceId: 'android:A', platform: 'android', serial: 'A' }, time: 2 })
  enabled.tick()
  assert.equal(String(sseClosed.response.body).includes('"action":"swipe"'), false, '开关关闭时不广播操作事件')

  // 开启开关的新宿主实例：写入事件日志后轮询会把 operation-start 广播给订阅的 SSE 连接。
  const autoHost = runHost({ autoOpenScreenOnAction: true })
  const sseOpen = await callRoute(autoHost, 'GET', '/easy-control-phone/api/events')
  assert.match(String(sseOpen.response.body), /"autoOpenScreenOnAction":true/)
  autoHost.tick()
  eventLog.emit({ type: 'operation-start', action: 'tap', title: '点击屏幕', device: { deviceId: 'android:A', platform: 'android', serial: 'A' }, time: 3 })
  autoHost.tick()
  assert.match(String(sseOpen.response.body), /"type":"operation-start"/, '开启后广播新操作事件')
  assert.match(String(sseOpen.response.body), /"action":"tap"/)
  // 宿主 tools/execute 钩子：开关关闭不广播；开启后直接 adb 在执行前经 SSE 广播 operation-start（按目标设备去重）。
  const toolMiddlewareOf = (host) => {
    const list = host.hooks.get('tools/execute') ?? []
    assert.equal(list.length, 1, '宿主应注册一个 tools/execute 审计中间件')
    return list[0]
  }
  const sseEventsSince = (response, offset) => String(response.body).slice(offset)
    .split(/\n\n/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => JSON.parse(chunk.slice('data: '.length)))
  const toolResultValue = { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: 'ok', stderr: '' } }
  const disabledTool = toolMiddlewareOf(enabled)
  let disabledNextCalls = 0
  const disabledArgs = { command: 'adb -s 9429a549 shell input tap 540 1200; adb devices -l' }
  const disabledToolResult = await disabledTool({ name: 'pwsh', arguments: disabledArgs }, async () => { disabledNextCalls += 1; return toolResultValue })
  assert.equal(disabledToolResult, toolResultValue)
  assert.equal(disabledNextCalls, 1)
  assert.equal(String(sseClosed.response.body).includes('"action":"adb"'), false, '开关关闭时直接 adb 不广播')
  const autoTool = toolMiddlewareOf(autoHost)
  const beforeDirect = String(sseOpen.response.body).length
  let autoNextCalls = 0
  const autoCommand = 'adb -s 9429a549 shell input tap 540 1200; adb -s 9429a549 shell input keyevent 3; adb -s B2 shell swipe 1 2 3 4; adb devices -l; adb -s 9429a549 shell getprop ro.product.model'
  const autoArgs = { command: autoCommand }
  const autoDirectResult = await autoTool({ name: 'pwsh', arguments: autoArgs }, async () => { autoNextCalls += 1; return toolResultValue })
  assert.equal(autoDirectResult, toolResultValue)
  assert.equal(autoNextCalls, 1)
  assert.deepEqual(autoArgs, { command: autoCommand }, '钩子不修改工具参数')
  const directEvents = sseEventsSince(sseOpen.response, beforeDirect)
  assert.equal(directEvents.length, 2, '只按目标设备广播一次，只读查询不触发')
  const autoEvent = directEvents.find((event) => event.device?.serial === '9429a549')
  assert.equal(autoEvent.type, 'operation-start')
  assert.equal(autoEvent.action, 'adb')
  assert.equal(autoEvent.title, 'ADB 命令')
  assert.equal(autoEvent.device.deviceId, 'android:9429a549')
  assert.equal(autoEvent.device.platform, 'android')
  assert.equal(typeof autoEvent.time, 'number')
  assert.equal(directEvents.some((event) => event.device?.serial === 'B2'), true, '同一命令的第二个目标设备也只广播一次')
  autoHost.tick()
  assert.equal(sseEventsSince(sseOpen.response, beforeDirect).filter((event) => event.type === 'operation-start' && event.action === 'adb').length, 2, '直接 adb 事件不经事件日志重复广播')
  // PTC 外层 run_code 不解析；内层 tools.pwsh 经同一钩子广播一次。
  const beforePtc = String(sseOpen.response.body).length
  const ptcResult = await autoTool({ name: 'run_code', arguments: { code: 'await tools.pwsh({ command: "adb -s PTC shell input tap 1 2" })' } }, async () => {
    return autoTool({ name: 'pwsh', arguments: { command: 'adb -s PTC shell input tap 1 2' } }, async () => toolResultValue)
  })
  assert.equal(ptcResult, toolResultValue)
  const ptcEvents = sseEventsSince(sseOpen.response, beforePtc)
  assert.equal(ptcEvents.length, 1, 'PTC 内层工具只触发一次自动打开事件')
  assert.equal(ptcEvents[0].device.deviceId, 'android:PTC')
  // 运行期开关变化：关闭期间不广播；开启后由现有 config 广播机制生效并即时响应；再次关闭后立即停止。
  let runtimeAutoOpen = false
  const dynamicHost = runHost({ autoOpenScreenOnAction: { get: () => runtimeAutoOpen } })
  const dynamicTool = toolMiddlewareOf(dynamicHost)
  const sseDynamic = await callRoute(dynamicHost, 'GET', '/easy-control-phone/api/events')
  assert.match(String(sseDynamic.response.body), /"autoOpenScreenOnAction":false/)
  const beforeDynamicOff = String(sseDynamic.response.body).length
  await dynamicTool({ name: 'pwsh', arguments: { command: 'adb -s DYN shell input tap 1 2' } }, async () => toolResultValue)
  assert.equal(sseEventsSince(sseDynamic.response, beforeDynamicOff).length, 0, '运行期开关关闭时不广播')
  runtimeAutoOpen = true
  dynamicHost.tick()
  assert.equal(sseEventsSince(sseDynamic.response, beforeDynamicOff).some((event) => event.type === 'config' && event.autoOpenScreenOnAction === true), true, '开启后按现有机制广播 config')
  const afterDynamicConfigOn = String(sseDynamic.response.body).length
  await dynamicTool({ name: 'pwsh', arguments: { command: 'adb -s DYN shell input tap 1 2' } }, async () => toolResultValue)
  const dynamicOnEvents = sseEventsSince(sseDynamic.response, afterDynamicConfigOn)
  assert.equal(dynamicOnEvents.length, 1)
  assert.equal(dynamicOnEvents[0].type, 'operation-start')
  assert.equal(dynamicOnEvents[0].action, 'adb')
  assert.equal(dynamicOnEvents[0].device.serial, 'DYN')
  runtimeAutoOpen = false
  const afterDynamicOn = String(sseDynamic.response.body).length
  await dynamicTool({ name: 'pwsh', arguments: { command: 'adb -s DYN shell input tap 3 4' } }, async () => toolResultValue)
  assert.equal(sseEventsSince(sseDynamic.response, afterDynamicOn).length, 0, '关闭后立即停止广播')
  dynamicHost.tick()
  assert.equal(sseEventsSince(sseDynamic.response, afterDynamicOn).some((event) => event.type === 'config' && event.autoOpenScreenOnAction === false), true, '关闭后按现有机制广播 config')
  dynamicHost.cleanupSkill()
  dynamicHost.cleanup()
  // 左侧「易控」入口开关：宿主配置默认显示；/config、SSE ready 与运行期 config 广播同步携带该字段。
  let runtimeLeftEntry = true
  const centerHost = runHost({ showLeftEntry: { get: () => runtimeLeftEntry } })
  const centerConfigRoute = await callRoute(centerHost, 'GET', '/easy-control-phone/api/config')
  assert.equal(JSON.parse(String(centerConfigRoute.response.body)).showLeftEntry, true)
  const centerStatusRoute = await callRoute(centerHost, 'GET', '/easy-control-phone/api/status')
  assert.equal(JSON.parse(String(centerStatusRoute.response.body)).config.showLeftEntry, true)
  const sseCenter = await callRoute(centerHost, 'GET', '/easy-control-phone/api/events')
  assert.match(String(sseCenter.response.body), /"ready".*"showLeftEntry":true/, 'SSE ready 应携带 showLeftEntry=true')
  const beforeCenterHide = String(sseCenter.response.body).length
  runtimeLeftEntry = false
  centerHost.tick()
  const hideConfig = sseEventsSince(sseCenter.response, beforeCenterHide)
  assert.equal(hideConfig.some((event) => event.type === 'config' && event.showLeftEntry === false && event.autoOpenScreenOnAction === false), true, '关闭入口后广播 config.showLeftEntry=false')
  const afterCenterHide = String(sseCenter.response.body).length
  runtimeLeftEntry = true
  centerHost.tick()
  assert.equal(sseEventsSince(sseCenter.response, afterCenterHide).some((event) => event.type === 'config' && event.showLeftEntry === true), true, '开启入口后广播 config.showLeftEntry=true')
  centerHost.cleanupSkill()
  centerHost.cleanup()
  // 连接管理类：无线连接成功经 route 广播 action='adb-connect' 触发自动打开；失败与普通 /connect 不广播。
  const routeHost = runHost({ autoOpenScreenOnAction: true }, {
    connectAddress: async (rawAddress) => {
      const address = String(rawAddress ?? '').trim()
      if (address === '10.9.9.9:5555') return { status: 502, body: { ok: false, error: 'connect failed' } }
      return { status: 200, body: { ok: true, message: 'connected to ' + address } }
    },
    pair: async (rawAddress) => {
      const address = String(rawAddress ?? '').trim()
      if (address === '10.9.9.9:37123') return { status: 200, body: { ok: true, paired: true, address: null, message: 'paired only' } }
      return { status: 200, body: { ok: true, paired: true, address: '192.168.1.9:5555', message: 'paired and connected' } }
    }
  })
  const sseRoute = await callRoute(routeHost, 'GET', '/easy-control-phone/api/events')
  const beforeRoute = String(sseRoute.response.body).length
  const routeConnected = await callRoute(routeHost, 'POST', '/easy-control-phone/api/adb/connect', { address: '192.168.1.9:5555' })
  assert.equal(routeConnected.status, 200, String(routeConnected.body))
  const routeEvents = sseEventsSince(sseRoute.response, beforeRoute)
  assert.equal(routeEvents.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify({ type: routeEvents[0].type, action: routeEvents[0].action, title: routeEvents[0].title, device: routeEvents[0].device })), {
    type: 'operation-start', action: 'adb-connect', title: 'ADB 无线连接',
    device: { deviceId: 'android:192.168.1.9:5555', platform: 'android', serial: '192.168.1.9:5555' }
  })
  const beforeRouteFail = String(sseRoute.response.body).length
  const routeFailed = await callRoute(routeHost, 'POST', '/easy-control-phone/api/adb/connect', { address: '10.9.9.9:5555' })
  assert.equal(routeFailed.status, 502, String(routeFailed.body))
  assert.equal(sseEventsSince(sseRoute.response, beforeRouteFail).length, 0, '无线连接失败不广播自动打开')
  const beforePlainConnect = String(sseRoute.response.body).length
  const plainConnect = await callRoute(routeHost, 'POST', '/easy-control-phone/api/connect', { platform: 'android', serial: 'C9', mode: 'screencap', maxSize: 720 })
  assert.equal(plainConnect.status, 400, String(plainConnect.body))
  assert.equal(sseEventsSince(sseRoute.response, beforePlainConnect).length, 0, '普通 /connect 由客户端自身发起，不广播自动打开避免重复连接')
  // 无线配对成功且已取得连接地址才广播 adb-pair；只配对未连接（address:null）不广播。
  const beforePair = String(sseRoute.response.body).length
  const pairConnected = await callRoute(routeHost, 'POST', '/easy-control-phone/api/adb/pair', { address: '192.168.1.9:37123', code: '123456' })
  assert.equal(pairConnected.status, 200, String(pairConnected.body))
  const pairEvents = sseEventsSince(sseRoute.response, beforePair)
  assert.equal(pairEvents.length, 1)
  assert.equal(pairEvents[0].type, 'operation-start')
  assert.equal(pairEvents[0].action, 'adb-pair')
  assert.equal(pairEvents[0].device.deviceId, 'android:192.168.1.9:5555')
  const beforePairOnly = String(sseRoute.response.body).length
  const pairOnly = await callRoute(routeHost, 'POST', '/easy-control-phone/api/adb/pair', { address: '10.9.9.9:37123', code: '123456' })
  assert.equal(pairOnly.status, 200, String(pairOnly.body))
  assert.equal(sseEventsSince(sseRoute.response, beforePairOnly).length, 0, '配对成功但未取得连接地址时不自动打开')
  routeHost.cleanupSkill()
  routeHost.cleanup()
  autoHost.cleanupSkill()
  autoHost.cleanup()
  await flush()
  assert.equal(autoHost.warnings.some((line) => line.includes('残留')), false)
  const provider = enabled.getProvider()
  assert.ok(provider, '应注册 skill provider')
  const candidates = await provider.list({})
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].name, 'easy-control-phone')
  const loaded = await provider.get(candidates[0], {})
  assert.match(loaded.content, /操作手机/)
  assert.equal(loaded.resourceBase.kind, 'directory')
  enabled.cleanupSkill()
  assert.equal(enabled.getProvider(), null)
  enabled.cleanup()
  await flush()
  assert.equal(enabled.registered.size, 0)
  assert.deepEqual(enabled.disposed.sort(), [...canonicalPaths].sort())

  const getter = runHost({ mode: { get: () => 'screencap' }, maxSize: { get: () => 0 } })
  assert.deepEqual(getter.warnings, [])
  const getterSettings = getter.getSettings()
  assert.equal(getterSettings.mode, 'screencap')
  assert.equal(getterSettings.maxSize, 0)
  getter.cleanupSkill()
  getter.cleanup()
  await flush()
})
