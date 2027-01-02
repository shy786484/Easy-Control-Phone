// 共享手机操作台：单例状态、连接单飞、入口所有权、控制复用与生命周期清理。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const tick = async (n = 8) => { for (let i = 0; i < n; i += 1) await Promise.resolve(); await new Promise((r) => setImmediate(r)) }
function loadExports() {
  let definition = null
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { definition = def } } }, document: {}, console, URL, URLSearchParams,
    AbortController, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval, performance
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  const react = { createElement: () => null, useState: (v) => [v, () => {}], useEffect: () => {}, useCallback: (f) => f, useMemo: (f) => f(), useRef: (v) => ({ current: v }) }
  return definition.factory(() => react).__test
}
const { createPhoneWorkspace, emitAutoOpenRequest } = loadExports()

function createBackend() {
  const devices = [
    { platform: 'android', serial: 'phone-a', state: 'device', online: true, deviceName: 'Pixel A' },
    { platform: 'android', serial: 'phone-b', state: 'device', online: true, deviceName: 'Pixel B' }
  ]
  const sessions = new Map()
  const calls = []
  const gates = []
  const intervals = new Map()
  const cleared = []
  let timerSeq = 0
  const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
  const backend = {
    devices, sessions, calls, gates, cleared,
    holdNextConnect() { let release; gates.push(new Promise((resolve) => { release = resolve })); return release },
    count(path, method = 'POST') { return calls.filter((c) => c.path === path && c.method === method).length },
    fetchImpl: async (url, init = {}) => {
      const path = String(url).replace('/easy-control-phone/api', '')
      const method = init.method || 'GET'
      const body = init.body ? JSON.parse(init.body) : {}
      calls.push({ path, method, body, keepalive: Boolean(init.keepalive) })
      if (path === '/status') return json({ devices, sessions: [...sessions.values()], adb: { ok: true }, ios: { ok: false }, activeId: sessions.values().next().value?.deviceId || null })
      if (path === '/connect') {
        if (gates.length) await gates.shift()
        const platform = body.platform || 'android'; const serial = body.serial
        const deviceId = platform + ':' + serial
        const info = { deviceId, platform, serial, state: 'running', deviceName: serial, maxSize: body.maxSize, tabId: body.tabId }
        sessions.set(deviceId, info)
        return json({ ok: true, session: info, activeId: deviceId })
      }
      if (path === '/disconnect') {
        const id = body.deviceId || [...sessions.keys()][0]
        const existed = sessions.delete(id)
        return json({ ok: true, disconnected: existed ? [id] : [], activeId: null })
      }
      if (path === '/activate') return json({ ok: true, activeId: body.deviceId, session: sessions.get(body.deviceId) })
      if (path === '/adb/disconnect') return json({ ok: true })
      if (path === '/adb/tcpip') return json({ ok: true, address: '192.168.1.5:5555' })
      return json({ ok: true })
    },
    timerOptions: {
      setIntervalImpl: (fn, ms) => { const id = ++timerSeq; intervals.set(id, ms); return id },
      clearIntervalImpl: (id) => { cleared.push(id); intervals.delete(id) },
      setTimeoutImpl: () => ++timerSeq, clearTimeoutImpl: () => {}
    }
  }
  return backend
}
function setup() {
  const backend = createBackend()
  const workspace = createPhoneWorkspace({ ...backend.timerOptions, fetchImpl: backend.fetchImpl, clientId: 'test-workspace' })
  return { backend, workspace }
}
const open = async (workspace, backend, id = 'center', kind = 'center') => {
  const release = workspace.registerHost({ id, kind })
  workspace.setHostVisible(id, true)
  await tick()
  return release
}

test('共享工作区：中心登记后仅一份状态轮询；未选设备不能连接；并发手动/自动连接同设备只发一次 POST，状态即时共享', async () => {
  const { backend, workspace } = setup()
  assert.equal(workspace.getState().status, null)
  assert.equal(workspace.getState().busy, '')
  const release = await open(workspace, backend)
  assert.equal(backend.count('/status', 'GET'), 1)
  assert.deepEqual([...backend.calls].filter((c) => c.method === 'GET').length, 1)
  assert.equal(backend.count('/connect', 'POST'), 0)
  assert.equal(workspace.getState().serial, 'phone-a')
  assert.equal(workspace.getState().sessions.length, 0)
  assert.equal(await workspace.connectTarget({ targetPlatform: 'android', targetSerial: '' }), null)
  assert.equal(backend.count('/connect', 'POST'), 0)
  const observed = []
  const stopA = workspace.subscribe((s) => observed.push({ busy: s.busy, sessions: s.sessions.map((x) => x.state), activeId: s.activeId }))
  const releaseGate = backend.holdNextConnect()
  const a = workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1600 })
  const b = workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1600 })
  emitAutoOpenRequest({ platform: 'android', serial: 'phone-a' })
  await tick()
  assert.equal(a, b, '两个入口的并发调用共享同一个 Promise')
  assert.equal(backend.count('/connect', 'POST'), 1)
  assert.equal(workspace.getState().busy, '正在连接…')
  assert.equal(workspace.getState().sessions.length, 0)
  assert.deepEqual(observed.at(-1), { busy: '正在连接…', sessions: [], activeId: null })
  releaseGate()
  await a
  const state = workspace.getState()
  assert.equal(state.busy, '')
  assert.equal(state.sessions.length, 1)
  assert.equal(state.sessions[0].state, 'running')
  assert.equal(state.activeId, 'android:phone-a')
  assert.deepEqual(observed.at(-1), { busy: '', sessions: ['running'], activeId: 'android:phone-a' })
  emitAutoOpenRequest({ platform: 'android', serial: 'phone-a' })
  await tick()
  assert.equal(backend.count('/connect', 'POST'), 1, '已连接设备的自动打开只聚焦')
  const releaseGate2 = backend.holdNextConnect()
  const c = workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-b', maxSize: 720 })
  const d = workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-b', maxSize: 720 })
  assert.equal(c, d)
  assert.equal(backend.count('/connect', 'POST'), 2, '不同设备可并行且各自单飞')
  releaseGate2()
  await c
  assert.equal(workspace.getState().sessions.length, 2)
  stopA(); release()
  await tick()
})

test('设备切换与操作状态共享：激活只发 /activate，不重建会话；同一控制器分发全部现有操作消息且忙碌状态不重复', async () => {
  const { backend, workspace } = setup()
  const release = await open(workspace, backend)
  await workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 })
  const b = workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-b', maxSize: 1280 })
  await tick(); for (const r of backend.gates) r?.(); await b
  const before = new Map(backend.sessions)
  const connectedBefore = backend.count('/connect', 'POST')
  await workspace.focusDevice('android:phone-a', false)
  assert.equal(backend.count('/activate', 'POST'), 1)
  assert.equal(workspace.getState().activeId, 'android:phone-a')
  assert.equal(backend.count('/connect', 'POST'), connectedBefore)
  assert.equal(backend.count('/disconnect', 'POST'), 0)
  assert.equal(backend.sessions.get('android:phone-b'), before.get('android:phone-b'))
  const sent = []
  const token = {}
  workspace.registerController('android:phone-a', { send: async (message) => { sent.push(message) }, releaseTouch: () => { sent.push('release') } }, token)
  const messages = [
    { kind: 'tap', x: 0.25, y: 0.5 }, { kind: 'long-press', x: 0.3, y: 0.4 }, { kind: 'swipe', points: [] },
    { kind: 'scroll', dx: 0, dy: 20 }, { kind: 'text', text: 'abc' }, { kind: 'key', keycode: 3 },
    { kind: 'back' }, { kind: 'home' }, { kind: 'app-switcher' }, { kind: 'rotate' }, { kind: 'notifications' }
  ]
  for (const message of messages) await workspace.sendActive(message)
  assert.deepEqual(sent, messages)
  await workspace.focusDevice('android:phone-b', false)
  assert.equal(sent.at(-1), 'release', '切走前旧设备只收尾按压，不重建连接')
  workspace.registerController('android:phone-a', null, {})
  assert.equal(backend.count('/disconnect', 'POST'), 0)
  const releaseB = workspace.updateRuntime('android:phone-b', { running: true, fps: 30 }, { owner: 'sidebar' })
  assert.equal(workspace.getState().runtimes['android:phone-b'].fps, 30)
  workspace.updateRuntime('android:phone-a', null, { owner: 'center' })
  assert.ok(workspace.getState().runtimes['android:phone-b'], '旧主机迟到的清理不能删掉新主机注册的运行时')
  release(); await tick()
})

test('入口所有权：两个入口同时存在仅一个活跃画面宿主；接管、隐藏、关闭一侧均不断开，最后关闭只清理自己的会话', async () => {
  const { backend, workspace } = setup()
  const releaseCenter = await open(workspace, backend, 'center', 'center')
  const releaseSide = workspace.registerHost({ id: 'sidebar:t1', kind: 'sidebar', tabId: 't1' })
  assert.equal(workspace.getState().ownerId, 'center', '隐藏的 keepMounted 页签不抢焦点')
  await workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 })
  const connectCount = backend.count('/connect', 'POST')
  const disconnectBefore = backend.count('/disconnect', 'POST')
  workspace.setHostVisible('sidebar:t1', true)
  assert.equal(workspace.getState().ownerId, 'sidebar:t1', '打开的可见入口成为活跃主机')
  assert.equal(backend.count('/connect', 'POST'), connectCount)
  assert.equal(backend.count('/disconnect', 'POST'), disconnectBefore)
  assert.equal(backend.count('/status', 'GET'), 1, '两个入口只共享一份状态轮询')
  assert.equal(workspace.activateHost('center'), true)
  assert.equal(workspace.getState().ownerId, 'center')
  releaseCenter()
  assert.equal(workspace.getState().ownerId, 'sidebar:t1', '释放宿主后自动交给剩余可见入口')
  assert.equal(backend.count('/disconnect', 'POST'), disconnectBefore)
  workspace.setHostVisible('sidebar:t1', false)
  assert.equal(workspace.getState().ownerId, null)
  assert.equal(workspace.getState().visibleHostCount, 0)
  assert.equal(backend.count('/disconnect', 'POST'), disconnectBefore, '只是折叠不删除 keepMounted 页签，不误断开')
  assert.ok(workspace.getState().sessions.length === 1)
  workspace.setHostVisible('sidebar:t1', true)
  assert.equal(workspace.getState().ownerId, 'sidebar:t1')
  workspace.releaseSidebarTab('t1')
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1)
  assert.equal(backend.calls.filter((c) => c.path === '/disconnect')[0].body.deviceId, 'android:phone-a')
  assert.equal(workspace.getState().sessions.length, 0)
  assert.equal(workspace.getState().runtimes && Object.keys(workspace.getState().runtimes).length, 0)
  assert.equal(workspace.getState().status, null)
  assert.equal(backend.cleared.length, 2, '隐藏时停掉第一份轮询，重新可见时新建一份，最终退出再清掉；任何时刻只有一份')
  releaseSide()
  workspace.dispose()
})

test('关闭重开与失联竞态：最后入口退出取消过期连接并停止定时器；迟到成功会话补偿断开；重开可再次连接且旧回调不复活', async () => {
  const { backend, workspace } = setup()
  const release1 = await open(workspace, backend, 'center', 'center')
  const gate = backend.holdNextConnect()
  const pending = workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 })
  await tick()
  assert.equal(backend.count('/connect', 'POST'), 1)
  release1()
  await tick()
  assert.equal(workspace.getState().status, null)
  assert.equal(backend.count('/disconnect', 'POST'), 0, '请求尚未返回时没有可断开的 deviceId')
  assert.equal(backend.cleared.length, 1)
  gate()
  assert.equal(await pending, null, '关闭后的迟到结果不得写入工作区')
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1, '对迟到建立的后端会话做一次补偿断开')
  assert.equal(backend.sessions.size, 0)
  assert.equal(workspace.getState().sessions.length, 0)
  assert.equal(workspace.getState().busy, '')
  const callsAfterClose = backend.calls.length
  emitAutoOpenRequest({ platform: 'android', serial: 'phone-b' })
  await tick()
  assert.equal(backend.calls.length, callsAfterClose, '无可见入口时自动打开只排队，不偷偷连接')
  const release2 = await open(workspace, backend, 'center', 'center')
  await tick()
  assert.equal(workspace.getState().serial, 'phone-b')
  const info = await workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-b', maxSize: 720 })
  assert.equal(info.state, 'running')
  assert.equal(workspace.getState().sessions.length, 1)
  assert.equal(workspace.getState().sessions[0].serial, 'phone-b')
  assert.equal(workspace.getState().error, '')
  release2(); workspace.dispose(); await tick()
  assert.equal(backend.sessions.size, 0)
})

test('连接失败与断开：失败清除 busy/单飞可重试；断开只影响目标设备；关闭清理不触碰非工作区拥有的后端会话', async () => {
  const { backend, workspace } = setup()
  const original = backend.fetchImpl
  let fail = true
  const fetchImpl = async (url, init) => {
    if (fail && String(url).endsWith('/connect')) { backend.calls.push({ path: '/connect', method: 'POST', body: JSON.parse(init.body) }); return { ok: false, status: 503, json: async () => ({ error: '设备暂时离线' }) } }
    return original(url, init)
  }
  const w = createPhoneWorkspace({ ...backend.timerOptions, fetchImpl, clientId: 'test-workspace-2' })
  const release = await open(w, backend, 'center', 'center')
  assert.equal(await w.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 }), null)
  assert.equal(w.getState().busy, '')
  assert.match(w.getState().error, /设备暂时离线/)
  fail = false
  const ok = await w.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 })
  assert.ok(ok)
  assert.equal(w.getState().error, '')
  backend.sessions.set('android:phone-external', { deviceId: 'android:phone-external', platform: 'android', serial: 'phone-external', state: 'running' })
  await w.refresh()
  assert.equal(w.getState().sessions.some((s) => s.serial === 'phone-external'), true)
  await w.disconnectDevice('android:phone-a')
  assert.equal(backend.sessions.has('android:phone-a'), false)
  assert.equal(backend.sessions.has('android:phone-external'), true)
  assert.equal(w.getState().busy, '')
  await w.refresh()
  assert.equal(w.getState().sessions.some((s) => s.serial === 'phone-external'), true)
  release(); w.dispose(); await tick()
  assert.equal(backend.sessions.has('android:phone-external'), true, '只清理工作区拥有的设备')
})

test('页面卸载兜底：pagehide 只释放一次自己拥有的会话；往返缓存不释放，销毁时移除监听', async () => {
  const backend = createBackend()
  const listeners = new Set()
  const removed = []
  const eventTarget = {
    addEventListener(type, fn) { if (type === 'pagehide') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'pagehide') { listeners.delete(fn); removed.push(fn) } }
  }
  const workspace = createPhoneWorkspace({
    ...backend.timerOptions, fetchImpl: backend.fetchImpl, clientId: 'pagehide-test', eventTarget
  })
  const release = await open(workspace, backend, 'center', 'center')
  await tick()
  assert.equal(listeners.size, 1, '工作区创建时登记页面卸载监听')
  assert.ok(await workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 }))
  backend.sessions.set('android:phone-external', { deviceId: 'android:phone-external', platform: 'android', serial: 'phone-external', state: 'running' })
  await workspace.refresh()
  for (const fn of [...listeners]) fn({ persisted: true })
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 0, '进入往返缓存不释放仍在恢复的页面')
  assert.equal(backend.sessions.has('android:phone-a'), true)
  assert.equal(workspace.getState().activeId, 'android:phone-a')
  for (const fn of [...listeners]) fn({ persisted: false })
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1, '真正关闭页面只发一次断开')
  const request = backend.calls.filter((c) => c.path === '/disconnect')[0]
  assert.equal(request.body.deviceId, 'android:phone-a')
  assert.equal(request.body.tabId, 'pagehide-test')
  assert.equal(request.keepalive, true, '关闭页面必须使用 keepalive 请求')
  assert.equal(backend.sessions.has('android:phone-a'), false)
  assert.equal(backend.sessions.has('android:phone-external'), true, '不处理其他入口或外部拥有的会话')
  assert.equal(workspace.getState().sessions.length, 0)
  assert.equal(workspace.getState().status, null)
  assert.equal(workspace.getState().hostCount, 0)
  assert.equal(removed.length, 1, '页面卸载清理完成后移除监听')
  for (const fn of [...listeners]) fn({ persisted: false })
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1, '重复 pagehide 不再发请求')
  release()
  workspace.dispose()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1, '已释放的宿主/工作区销毁不会重复断开')
  assert.equal(removed.length, 1)
})

test('工作区销毁会注销尚未触发的 pagehide 监听，之后无残留清理', async () => {
  const backend = createBackend()
  const listeners = new Set()
  const removed = []
  const eventTarget = {
    addEventListener(type, fn) { if (type === 'pagehide') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'pagehide') { listeners.delete(fn); removed.push(fn) } }
  }
  const workspace = createPhoneWorkspace({ ...backend.timerOptions, fetchImpl: backend.fetchImpl, clientId: 'pagehide-dispose', eventTarget })
  const release = await open(workspace, backend, 'center', 'center')
  await tick()
  workspace.dispose()
  assert.equal(listeners.size, 0)
  assert.equal(removed.length, 1)
  release()
  for (const fn of [...removed]) fn({ persisted: false })
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 0)
})

test('交接空档保护：主面板切回会话时旧宿主先卸载，不误断会话；新宿主登记即解除保护并可继续同步', async () => {
  const backend = createBackend()
  const timers = new Map()
  let timerSeq = 100
  const timerOptions = {
    ...backend.timerOptions,
    setTimeoutImpl: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id },
    clearTimeoutImpl: (id) => { timers.delete(id) }
  }
  const workspace = createPhoneWorkspace({ ...timerOptions, fetchImpl: backend.fetchImpl, clientId: 'handoff-test' })
  const releaseCenter = await open(workspace, backend, 'center', 'center')
  await tick()
  assert.ok(await workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 }))
  const releaseHold = workspace.holdCleanup(3000)
  assert.equal(timers.size, 1, '交接保护设置了超时兜底')
  assert.equal([...timers.values()][0].ms, 3000)
  releaseCenter()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 0, '交接空档不得误断刚连接的设备')
  assert.equal(backend.sessions.has('android:phone-a'), true)
  assert.equal(workspace.getState().sessions.length, 1, '会话状态保持可供新宿主直接复用')
  assert.equal(workspace.getState().activeId, 'android:phone-a')
  assert.equal(workspace.getState().ownerId, null)
  assert.equal(workspace.getState().hostCount, 0)
  assert.ok(workspace.getState().status, '轮询数据保留，新宿主无需重连即可渲染')
  const releaseSide = workspace.registerHost({ id: 'sidebar:t1', kind: 'sidebar', tabId: 't1' })
  workspace.setHostVisible('sidebar:t1', true)
  await tick()
  assert.equal(timers.size, 0, '新宿主登记后立即释放交接定时器')
  releaseHold()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 0)
  assert.equal(workspace.getState().ownerId, 'sidebar:t1')
  assert.equal(workspace.getState().sessions.length, 1)
  releaseSide()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1, '新宿主真正关闭后才释放一次')
  assert.equal(backend.sessions.has('android:phone-a'), false)
  workspace.dispose()
})

test('交接超时兜底：侧栏最终未挂载时清理暂存会话；显式释放或销毁不重复断开', async () => {
  const backend = createBackend()
  const timers = new Map()
  let timerSeq = 100
  const timerOptions = {
    ...backend.timerOptions,
    setTimeoutImpl: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id },
    clearTimeoutImpl: (id) => { timers.delete(id) }
  }
  const workspace = createPhoneWorkspace({ ...timerOptions, fetchImpl: backend.fetchImpl, clientId: 'handoff-expiry' })
  const releaseCenter = await open(workspace, backend, 'center', 'center')
  await tick()
  assert.ok(await workspace.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 }))
  workspace.holdCleanup(3000)
  releaseCenter()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 0)
  const pending = [...timers.entries()]
  assert.equal(pending.length, 1)
  pending[0][1].fn()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1, '超时后没有新宿主则正常清理')
  assert.equal(backend.sessions.has('android:phone-a'), false)
  assert.equal(workspace.getState().status, null)
  assert.equal(workspace.getState().sessions.length, 0)
  workspace.dispose()
  await tick()
  assert.equal(backend.count('/disconnect', 'POST'), 1)

  const backend2 = createBackend()
  const workspace2 = createPhoneWorkspace({ ...backend2.timerOptions, fetchImpl: backend2.fetchImpl, clientId: 'handoff-explicit' })
  const release2 = await open(workspace2, backend2, 'center', 'center')
  await tick()
  await workspace2.connectTarget({ targetPlatform: 'android', targetSerial: 'phone-a', maxSize: 1280 })
  const cancel = workspace2.holdCleanup(3000)
  release2()
  await tick()
  cancel()
  await tick()
  assert.equal(backend2.count('/disconnect', 'POST'), 1, '显式释放保护立即触发正常清理')
  assert.equal(backend2.sessions.size, 0)
  cancel()
  workspace2.dispose()
  await tick()
  assert.equal(backend2.count('/disconnect', 'POST'), 1, '重复释放/销毁不重复断开')
})
