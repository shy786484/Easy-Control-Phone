// 「易控」左侧快捷入口与中心页回归：
// 1) 宿主配置 showLeftEntry 控制主面板与快捷入口的注册/释放，未知或关闭时不注册，不打开右侧栏；
// 2) 中心页读取真实 /status 与 /history 结构，支持筛选、分页、刷新、空/错误态，只有显式按钮才打开右侧手机页签。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const flushAsync = async (rounds = 8) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve)) }

function createStubReact() {
  return {
    createElement(type, props, ...children) {
      const resolved = { ...(props || {}) }
      if (children.length > 0) resolved.children = children.length === 1 ? children[0] : children
      return { type, props: resolved }
    },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useEffect() {},
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(initial) { return { current: initial } }
  }
}

function createSandbox({ react, fetchImpl, document: doc }) {
  let definition = null
  let nextTimer = 1
  const intervals = []
  const timeouts = []
  const documentObject = doc || {
    visibilityState: 'visible',
    listeners: new Map(),
    addEventListener(name, fn) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(fn) },
    removeEventListener(name, fn) { this.listeners.get(name)?.delete(fn) }
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { definition = def } } },
    document: documentObject,
    console, URL, URLSearchParams, AbortController, AbortSignal, performance,
    fetch: fetchImpl || (async () => ({ ok: false, status: 404, json: async () => ({}) })),
    navigator: { userAgent: '', platform: 'Win32' },
    setInterval(fn, ms) { const id = nextTimer++; intervals.push({ id, fn, ms, cleared: false }); return id },
    clearInterval(id) { const timer = intervals.find((item) => item.id === id); if (timer) timer.cleared = true },
    setTimeout(fn, ms) { const id = nextTimer++; timeouts.push({ id, fn, ms, cleared: false }); return id },
    clearTimeout(id) { const timer = timeouts.find((item) => item.id === id); if (timer) timer.cleared = true }
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(definition && typeof definition.factory === 'function', '客户端应注册到 window.__ModuleLoader__')
  const exportsObject = definition.factory((name) => {
    if (name === 'react') return react
    throw new Error('unexpected require: ' + name)
  })
  return { exportsObject, sandbox, intervals, timeouts, documentObject }
}

function createRegistrationHarness({ initialShow, fetchThrows = false }) {
  let show = initialShow
  const fetchLog = []
  const entries = []
  const react = createStubReact()
  const fetchImpl = async (url) => {
    const href = String(url)
    fetchLog.push(href)
    if (!/\/config(?:$|\?)/.test(href)) throw new Error('unexpected fetch ' + href)
    if (fetchThrows) throw new Error('offline')
    if (show === null) return { ok: false, status: 503, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ showLeftEntry: show, autoOpenScreenOnAction: false }) }
  }
  const vmEnv = createSandbox({ react, fetchImpl })
  const slots = {
    register(options, Component) {
      const entry = { options, Component, active: true, disposeCalls: 0, existing: false }
      entries.push(entry)
      return () => { entry.disposeCalls += 1; entry.active = false }
    },
    inject(name, registerNow) {
      assert.ok(['main', 'sidebar.panellist'].includes(name), '只应注入主面板与左侧快捷入口槽')
      return registerNow()
    }
  }
  const existing = { options: { name: 'sidebar.panellist', id: 'someone-else', order: 999, label: () => '其他' }, Component: () => null, active: true, disposeCalls: 0, existing: true }
  entries.push(existing)
  const right = { openTabCalls: [], openTab(kind) { this.openTabCalls.push(kind) }, isExpanded() { return false }, openTabs: { getSnapshot() { return [] } } }
  const layout = { selectPanelCalls: [], panelInfo: { getSnapshot() { return { activePanelId: null } } }, selectPanel(id) { this.selectPanelCalls.push(id) } }
  const cleanups = []
  const ctx = {
    effect() { return () => {} },
    inject(deps, callback) {
      if (Array.isArray(deps) && deps.length === 1 && deps[0] === 'slots') {
        callback({ slots, effect(fn) { const cleanup = fn(); cleanups.push(cleanup); return cleanup } })
        return () => {}
      }
      if (Array.isArray(deps) && deps.length === 1 && deps[0] === 'sidebarRight') {
        callback({ get(name) { return name === 'sidebarRight' ? right : undefined }, effect() { return () => {} } })
        return () => {}
      }
      if (Array.isArray(deps) && deps.length === 1 && deps[0] === 'layout') {
        callback({ get(name) { return name === 'layout' ? layout : undefined }, effect() { return () => {} } })
        return () => {}
      }
      return () => {}
    }
  }
  vmEnv.exportsObject.apply(ctx)
  return { vmEnv, exportsObject: vmEnv.exportsObject, entries, existing, right, layout, fetchLog, cleanups, intervals: vmEnv.intervals, setShow(next) { show = next } }
}
const activeEntries = (harness) => harness.entries.filter((entry) => !entry.existing && entry.active)
const disposeAll = (harness) => { for (const cleanup of harness.cleanups) { if (typeof cleanup === 'function') cleanup() } }

test('左侧快捷入口：配置关闭时初始不注册；开启后注册「易控」主面板与入口，关闭后释放且不触达右侧栏', async () => {
  const harness = createRegistrationHarness({ initialShow: false })
  assert.equal(activeEntries(harness).length, 0, '首次配置到达前不注册')
  await flushAsync()
  assert.equal(activeEntries(harness).length, 0, '配置关闭时不注册入口与主面板')
  assert.equal(harness.existing.active, true, '不得影响其他入口')
  const api = harness.exportsObject.__test
  assert.equal(api.rightSidebarRef.current, harness.right, 'sidebarRight 必须来自真实依赖注入')
  assert.equal(api.layoutRef.current, harness.layout, 'layout 必须来自真实依赖注入')

  api.centerEntryState.set(true)
  const active = activeEntries(harness)
  assert.equal(active.length, 2, '开启后只注册主面板与左侧列表项各一次')
  const main = active.find((entry) => entry.options.name === 'main')
  const entry = active.find((entry) => entry.options.name === 'sidebar.panellist')
  assert.ok(main && entry)
  assert.deepEqual(Object.keys(main.options).sort(), ['key', 'name'])
  assert.equal(main.options.key, 'easy-control-phone-center')
  assert.equal(main.Component, api.CenterPanel)
  assert.deepEqual(Object.keys(entry.options).sort(), ['id', 'label', 'name', 'order'])
  assert.equal(entry.options.id, 'easy-control-phone-center')
  assert.equal(entry.options.order, 25)
  assert.equal(entry.options.label(), '易控')
  assert.equal(entry.Component, api.CenterEntryIcon)
  assert.deepEqual(harness.right.openTabCalls, [], '注册入口不得主动打开右侧栏')
  assert.equal(harness.existing.active, true)
  assert.equal(harness.existing.disposeCalls, 0)

  api.centerEntryState.set(false)
  assert.equal(activeEntries(harness).length, 0, '关闭入口后释放全部注册')
  assert.equal(main.disposeCalls, 1)
  assert.equal(entry.disposeCalls, 1)
  assert.equal(harness.existing.active, true, '关闭入口后其他入口不受影响')
  assert.equal(harness.existing.disposeCalls, 0)

  api.centerEntryState.set(true)
  const again = activeEntries(harness)
  assert.equal(again.length, 2)
  assert.ok(again.every((item) => !active.includes(item)), '重新开启应重建注册')
  api.centerEntryState.set(true)
  assert.equal(activeEntries(harness).length, 2, '相同配置值不重复重建')
  assert.ok(again.every((item) => item.disposeCalls === 0))
  assert.deepEqual(harness.right.openTabCalls, [])
  disposeAll(harness)
  assert.equal(activeEntries(harness).length, 0, '作用域销毁时释放注册')
  assert.equal(harness.existing.active, true)
  assert.ok(harness.intervals.every((timer) => timer.cleared), '入口配置轮询随作用域销毁清理')
})

test('左侧快捷入口：默认显示按首次配置注册；轮询响应开关变化；配置读取失败保持未注册', async () => {
  const harness = createRegistrationHarness({ initialShow: true })
  assert.equal(activeEntries(harness).length, 0, '配置未知时不抢先注册')
  await flushAsync()
  const first = activeEntries(harness)
  assert.equal(first.length, 2, '默认显示时首次配置到达后出现入口')
  const poll = harness.intervals.find((timer) => timer.ms === 15000 && !timer.cleared)
  assert.ok(poll, '应轮询宿主配置以兜底同步入口开关')

  harness.setShow(false)
  poll.fn()
  await flushAsync()
  assert.equal(activeEntries(harness).length, 0, '持久化配置关闭后入口与主面板注销')
  assert.ok(first.every((entry) => entry.disposeCalls === 1))

  harness.setShow(true)
  poll.fn()
  await flushAsync()
  const second = activeEntries(harness)
  assert.equal(second.length, 2)
  assert.ok(second.every((entry) => !first.includes(entry)))
  assert.equal(harness.existing.active, true)
  disposeAll(harness)

  const failing = createRegistrationHarness({ initialShow: null, fetchThrows: true })
  await flushAsync()
  assert.equal(activeEntries(failing).length, 0, '配置读取失败不得误注册或误报入口')
  assert.equal(failing.existing.active, true)
  failing.exportsObject.__test.centerEntryState.set(true)
  assert.equal(activeEntries(failing).length, 2, '后续收到明确配置后仍可注册')
  disposeAll(failing)
})

function createReactRuntime() {
  const hooks = []
  let cursor = 0
  let dirty = false
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const useHook = (create) => { const index = cursor++; if (!(index in hooks)) hooks[index] = create(); return hooks[index] }
  const ReactShim = {
    createElement(type, props, ...children) {
      const resolved = { ...(props || {}) }
      if (children.length > 0) resolved.children = children.length === 1 ? children[0] : children
      return { type, props: resolved }
    },
    useState(initial) {
      const slot = useHook(() => ({ kind: 'state', value: typeof initial === 'function' ? initial() : initial }))
      return [slot.value, (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next
        if (Object.is(value, slot.value)) return
        slot.value = value
        dirty = true
      }]
    },
    useRef(initial) { return useHook(() => ({ kind: 'ref', current: initial })) },
    useEffect(fn, deps) {
      const slot = useHook(() => ({ kind: 'effect', mounted: false, cleanup: undefined, deps: undefined, pending: false, next: null }))
      const changed = !slot.mounted || deps === undefined || !sameDeps(deps, slot.deps)
      if (changed) { slot.pending = true; slot.next = fn; slot.nextDeps = deps === undefined ? undefined : [...deps] }
    },
    useCallback(fn, deps) {
      const slot = useHook(() => ({ kind: 'callback', fn: null, deps: undefined }))
      if (slot.fn && sameDeps(deps, slot.deps)) return slot.fn
      slot.fn = fn
      slot.deps = Array.isArray(deps) ? [...deps] : undefined
      return fn
    },
    useMemo(factory, deps) {
      const slot = useHook(() => ({ kind: 'memo', ready: false, value: undefined, deps: undefined }))
      if (slot.ready && sameDeps(deps, slot.deps)) return slot.value
      slot.value = factory()
      slot.deps = Array.isArray(deps) ? [...deps] : undefined
      slot.ready = true
      return slot.value
    }
  }
  function mount(Component, props) {
    let tree
    const renderPass = () => {
      cursor = 0
      dirty = false
      tree = Component(props)
      const pending = hooks.filter((slot) => slot && slot.kind === 'effect' && slot.pending)
      for (const slot of pending) {
        slot.pending = false
        if (slot.mounted) { try { slot.cleanup?.() } catch {} }
        slot.mounted = true
        slot.deps = slot.nextDeps
        const cleanup = slot.next()
        slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined
      }
    }
    const flush = () => {
      for (let pass = 0; pass < 30; pass += 1) {
        renderPass()
        if (!dirty) return tree
      }
      throw new Error('组件渲染未收敛')
    }
    flush()
    return {
      get tree() { return tree },
      flush,
      unmount() {
        for (const slot of hooks) {
          if (slot && slot.kind === 'effect' && slot.mounted) {
            try { slot.cleanup?.() } catch {}
            slot.cleanup = undefined
            slot.mounted = false
          }
        }
      }
    }
  }
  return { ReactShim, mount }
}

function nodes(root, predicate, out = []) {
  if (!root) return out
  if (Array.isArray(root)) { for (const item of root) nodes(item, predicate, out); return out }
  if (typeof root !== 'object') return out
  if (predicate(root)) out.push(root)
  if (root.props && 'children' in root.props) nodes(root.props.children, predicate, out)
  return out
}
function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return textOf(node.props?.children)
  return ''
}
const buttonWithText = (root, label) => nodes(root, (node) => node.type === 'button' && textOf(node).includes(label))[0]

function makeRecords() {
  const now = Date.now()
  const android = { deviceId: 'android:EMU-1', displayName: 'Pixel 9', serial: 'EMU-1', platform: 'android' }
  const ios = { deviceId: 'ios:IOS-1', displayName: 'iPhone 15', serial: 'IOS-1', platform: 'ios' }
  const records = [
    { id: 'r0', time: now - 1000, action: 'tap', title: '点击', ok: true, source: 'plugin', category: 'operation', summary: '点击屏幕 (120, 240)', device: android },
    { id: 'r1', time: now - 61000, action: 'key', title: '按键', ok: false, source: 'plugin', category: 'operation', errorCode: 'ADB_TIMEOUT', summary: '按键超时', device: android },
    { id: 'r2', time: now - 121000, action: 'unlock', title: '唤醒', pending: true, source: 'manual', summary: '等待设备解锁', device: ios }
  ]
  for (let i = 3; i < 22; i += 1) records.push({ id: 'r' + i, time: now - (i + 1) * 60000, action: 'tap', title: '点击', ok: true, source: 'plugin', category: 'operation', summary: '批量记录 ' + i, device: android })
  return records
}
function makeStatus() {
  return {
    adb: { ok: true }, ios: { ok: true },
    devices: [
      { serial: 'EMU-1', state: 'device', platform: 'android' },
      { serial: 'OFF-1', state: 'offline', platform: 'android' },
      { serial: 'IOS-1', state: 'device', platform: 'ios' }
    ],
    sessions: [
      { deviceId: 'android:EMU-1', platform: 'android', serial: 'EMU-1', deviceName: 'Pixel 9', state: 'running' },
      { deviceId: 'ios:IOS-1', platform: 'ios', serial: 'IOS-1', deviceName: 'iPhone 15', state: 'connecting' }
    ],
    history: { total: 22 }
  }
}

function createCenterHarness() {
  const documentObject = {
    visibilityState: 'visible', listeners: new Map(),
    addEventListener(name, fn) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name).add(fn) },
    removeEventListener(name, fn) { this.listeners.get(name)?.delete(fn) }
  }
  const state = { failStatus: false, failHistory: false, status: makeStatus(), records: makeRecords(), historyEnabled: true }
  const fetchLog = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    fetchLog.push({ url: href, method: init.method || 'GET' })
    const parsed = new URL(href, 'http://dsh.local')
    if (parsed.pathname.endsWith('/api/status')) {
      if (state.failStatus) return { ok: false, status: 503, json: async () => ({ error: '服务暂时不可用' }) }
      return { ok: true, status: 200, json: async () => state.status }
    }
    if (parsed.pathname.endsWith('/api/history')) {
      if (state.failHistory) return { ok: false, status: 500, json: async () => ({ error: '历史服务异常' }) }
      const limit = Number(parsed.searchParams.get('limit') || 20)
      const offset = Number(parsed.searchParams.get('offset') || 0)
      const failedOnly = parsed.searchParams.get('ok') === 'false'
      const items = state.records.filter((item) => failedOnly ? item.ok === false && !item.pending : true)
      const page = items.slice(offset, offset + limit)
      return { ok: true, status: 200, json: async () => ({ ok: true, enabled: state.historyEnabled, total: items.length, records: page, max: 500 }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const runtime = createReactRuntime()
  const vmEnv = createSandbox({ react: runtime.ReactShim, fetchImpl, document: documentObject })
  const right = { openTabCalls: [], openTab(kind) { this.openTabCalls.push(kind) } }
  const api = vmEnv.exportsObject.__test
  api.rightSidebarRef.current = right
  const autoOpenRequests = []
  const unsubscribe = api.subscribeAutoOpen((request) => autoOpenRequests.push(request))
  return { state, runtime, vmEnv, right, fetchLog, autoOpenRequests, unsubscribe, documentObject, intervals: vmEnv.intervals }
}

test('中心页：真实状态与共享历史渲染；筛选搜索、加载更多、刷新与显式打开侧栏', async () => {
  const harness = createCenterHarness()
  const api = harness.vmEnv.exportsObject.__test
  const seed = makeRecords()
  for (let i = 0; i < 483; i += 1) seed.push({ id: 'extra-' + i, time: Date.now() - (30 + i) * 1000, action: 'tap', title: '点击', ok: true, source: 'plugin', category: 'operation', summary: '批量记录 ' + i, device: seed[0].device })
  harness.state.records = seed
  const view = harness.runtime.mount(api.CenterPanel, {})
  await flushAsync(); view.flush(); await flushAsync(); view.flush()
  const history = () => nodes(view.tree, (node) => node.props?.className === 'dpm-history')[0]
  const rows = () => nodes(history(), (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dpm-history__row'))
  const field = (label) => nodes(history(), (node) => ['select', 'input'].includes(node.type) && node.props['aria-label'] === label)[0]
  const toggle = () => nodes(view.tree, (node) => node.props?.['data-testid'] === 'history-toggle')[0]
  assert.equal(toggle().props['aria-expanded'], false, '首次安装中心历史默认折叠')
  assert.equal(rows().length, 0, '折叠态不渲染列表行')
  assert.equal(field('搜索操作历史'), undefined, '折叠态不渲染筛选搜索')
  assert.equal(textOf(view.tree).includes('还没有操作记录'), false, '折叠态不渲染正文空提示')
  toggle().props.onClick(); view.flush()
  assert.equal(toggle().props['aria-expanded'], true, '点击标题栏展开共享历史')
  assert.ok(history(), '展开后直接渲染共享 PhoneHistory，而不是旧摘要')
  assert.ok(!nodes(view.tree, (node) => node.props?.className === 'ecp-center__history').length, '旧中心历史卡片不得回流')
  assert.equal(harness.right.openTabCalls.length, 0, '仅显示中心页不得打开右侧栏')
  assert.equal(harness.autoOpenRequests.length, 0, '仅显示中心页不得消费自动打开请求')
  const initialText = textOf(view.tree)
  assert.match(initialText, /易控/); assert.match(initialText, /设备与操作中心/)
  assert.equal(nodes(view.tree, (node) => node.props?.['data-testid'] === 'ecp-center-device').length, 3)
  for (const text of ['Pixel 9', 'iPhone 15', '投屏中', '正在连接', '离线', '2 台设备在线，1 台正在投屏']) assert.match(initialText, new RegExp(text))
  assert.equal(rows().length, 500, '首屏取最近 500 条')
  assert.match(textOf(history()), /操作历史（500）/)
  assert.match(textOf(history()), /已显示 500 \/ 505 条/)
  for (const label of ['按手机筛选', '按操作类型筛选', '按来源筛选', '按操作类别筛选', '按操作结果筛选', '搜索操作历史']) assert.ok(field(label), '共享筛选缺少：' + label)
  assert.match(field('搜索操作历史').props.placeholder, /搜索动作、设备、命令或错误码/)
  assert.equal(field('按操作结果筛选').props.value, 'all')
  assert.ok(harness.fetchLog.every((call) => call.method === 'GET'), '中心页数据请求必须全为只读 GET')
  const historyCalls = () => harness.fetchLog.filter((call) => call.url.includes('/api/history')).map((call) => call.url)
  assert.match(historyCalls()[0], /limit=500&offset=0/)
  assert.equal(historyCalls().some((url) => url.includes('ok=false')), false)

  // 追加下一页由同一个控制器完成，筛选自持在共享 PhoneHistory。
  buttonWithText(history(), '加载更多').props.onClick()
  await flushAsync(); view.flush(); await flushAsync()
  assert.match(historyCalls().at(-1), /limit=500&offset=500/)
  assert.equal(rows().length, 505)
  assert.equal(buttonWithText(history(), '加载更多'), undefined)
  assert.match(textOf(history()), /已显示 505 \/ 505 条/)

  field('按操作结果筛选').props.onChange({ target: { value: 'failed' } }); view.flush()
  assert.equal(rows().length, 1); assert.match(textOf(rows()[0]), /按键超时/); assert.match(textOf(rows()[0]), /按键/)
  field('搜索操作历史').props.onChange({ target: { value: 'ADB_TIMEOUT' } }); view.flush(); assert.equal(rows().length, 1)
  field('搜索操作历史').props.onChange({ target: { value: '不存在的摘要' } }); field('按操作结果筛选').props.onChange({ target: { value: 'all' } }); view.flush()
  assert.equal(rows().length, 0); assert.match(textOf(history()), /暂无匹配的操作历史/); assert.match(textOf(history()), /已匹配 0 \/ 505 条/); assert.match(textOf(history()), /操作历史（0\/505）/)
  field('搜索操作历史').props.onChange({ target: { value: '' } }); view.flush(); assert.equal(rows().length, 505)
  field('按来源筛选').props.onChange({ target: { value: 'manual' } }); view.flush(); assert.equal(rows().length, 1); assert.match(textOf(rows()[0]), /等待设备解锁/)
  field('按操作类别筛选').props.onChange({ target: { value: 'connection' } }); view.flush(); assert.equal(rows().length, 0)
  field('按操作类别筛选').props.onChange({ target: { value: 'operation' } }); field('按操作类型筛选').props.onChange({ target: { value: 'key' } }); field('按来源筛选').props.onChange({ target: { value: 'all' } }); view.flush()
  assert.ok(rows().length >= 1); assert.ok(rows().every((row) => row.props['data-action'] === 'key'))
  field('按操作类型筛选').props.onChange({ target: { value: 'all' } }); field('按手机筛选').props.onChange({ target: { value: 'ios:IOS-1' } }); view.flush(); assert.equal(rows().length, 1)
  field('按手机筛选').props.onChange({ target: { value: 'all' } }); view.flush(); assert.equal(rows().length, 505)
  // 共享清除入口仍在组件内；首次点击只进入确认态，取消不会发 DELETE。
  buttonWithText(history(), '清除').props.onClick(); view.flush()
  assert.ok(nodes(history(), (n) => n.props?.['data-testid'] === 'history-clear-confirm-row').length)
  buttonWithText(history(), '取消').props.onClick(); view.flush(); assert.equal(harness.fetchLog.some((call) => call.method === 'DELETE'), false)

  const openPixel = nodes(view.tree, (node) => node.type === 'button' && node.props['aria-label'] === '查看 Pixel 9 的手机页签')[0]
  assert.ok(openPixel); openPixel.props.onClick()
  assert.deepEqual(harness.right.openTabCalls, ['easy-control-phone'])
  assert.equal(harness.autoOpenRequests.length, 1); assert.equal(harness.autoOpenRequests[0].action, 'center-open'); assert.equal(harness.autoOpenRequests[0].deviceId, 'android:EMU-1')
  buttonWithText(view.tree, '打开手机侧栏').props.onClick(); assert.deepEqual(harness.right.openTabCalls, ['easy-control-phone', 'easy-control-phone']); assert.equal(harness.autoOpenRequests.length, 1)

  // 手动刷新同时刷新状态与共享历史，完成后回到第一页，忙碌时禁用。
  const refreshButton = () => nodes(view.tree, (node) => node.type === 'button' && node.props['aria-label'] === '刷新设备状态与操作记录')[0]
  const beforeRefresh = harness.fetchLog.length
  refreshButton().props.onClick(); view.flush(); assert.equal(refreshButton().props.disabled, true)
  await flushAsync(); view.flush(); await flushAsync(); view.flush()
  assert.ok(harness.fetchLog.length >= beforeRefresh + 2); assert.equal(refreshButton().props.disabled, false)
  assert.match(textOf(view.tree), /已更新/); assert.equal(rows().length, 500); assert.match(historyCalls().at(-1), /offset=0/)

  // 状态与历史各有自己的低速轮询；隐藏时都跳过，可见时同时恢复。
  const timers = harness.intervals.filter((item) => item.ms === 15000 && !item.cleared)
  assert.equal(timers.length, 2, '状态与历史各一个共享低频刷新器')
  harness.documentObject.visibilityState = 'hidden'; const beforeHidden = harness.fetchLog.length
  for (const timer of timers) timer.fn(); await flushAsync(); assert.equal(harness.fetchLog.length, beforeHidden)
  harness.documentObject.visibilityState = 'visible'; for (const timer of timers) timer.fn()
  await flushAsync(); view.flush(); await flushAsync(); view.flush()
  assert.equal(harness.fetchLog.length, beforeHidden + 2, '可见时同步设备状态与共享历史')
  view.unmount(); harness.unsubscribe()
  assert.ok(harness.intervals.every((item) => item.cleared), '卸载时清理两侧的定时器')
  assert.equal(harness.documentObject.listeners.get('visibilitychange')?.size || 0, 0, '卸载时移除可见性监听')
})

test('中心页：空状态、历史关闭、接口失败与重试恢复', async () => {
  // 无设备、无历史且历史功能关闭。
  const empty = createCenterHarness()
  empty.state.status = { adb: { ok: true }, ios: { ok: true }, devices: [], sessions: [], history: { total: 0 } }
  empty.state.records = []
  empty.state.historyEnabled = false
  let view = empty.runtime.mount(empty.vmEnv.exportsObject.__test.CenterPanel, {})
  await flushAsync()
  view.flush()
  await flushAsync()
  view.flush()
  const emptyToggle = () => nodes(view.tree, (node) => node.props?.['data-testid'] === 'history-toggle')[0]
  assert.equal(emptyToggle().props['aria-expanded'], false)
  assert.equal(textOf(view.tree).includes('历史记录已在设置中关闭'), false, '折叠态不展示历史关闭提示正文')
  emptyToggle().props.onClick(); view.flush()
  assert.equal(emptyToggle().props['aria-expanded'], true, '展开后恢复历史正文')
  assert.match(textOf(view.tree), /尚未发现已连接的设备/)
  assert.match(textOf(view.tree), /还没有发现设备/)
  assert.match(textOf(view.tree), /历史记录已在设置中关闭/)
  assert.ok(buttonWithText(view.tree, '刷新设备'), '空设备状态提供显式刷新操作')
  assert.ok(buttonWithText(view.tree, '打开手机侧栏'), '空设备状态仍可进入原有手机侧栏')
  view.unmount()

  // 接口失败：展示错误状态与重试操作，不泄漏为未捕获异常；恢复后清空错误并显示空态。
  const failing = createCenterHarness()
  failing.state.failStatus = true
  failing.state.failHistory = true
  view = failing.runtime.mount(failing.vmEnv.exportsObject.__test.CenterPanel, {})
  await flushAsync()
  view.flush()
  await flushAsync()
  view.flush()
  const failToggle = () => nodes(view.tree, (node) => node.props?.['data-testid'] === 'history-toggle')[0]
  assert.equal(failToggle().props['aria-expanded'], false)
  failToggle().props.onClick(); view.flush()
  assert.match(textOf(view.tree), /设备状态读取失败/)
  assert.match(textOf(view.tree), /服务暂时不可用/)
  assert.match(textOf(view.tree), /历史服务异常/)
  assert.equal(textOf(view.tree).includes('暂无'), false)
  failing.state.failStatus = false
  failing.state.failHistory = false
  failing.state.status = { adb: { ok: true }, ios: { ok: true }, devices: [], sessions: [], history: { total: 0 } }
  failing.state.records = []
  const retryButton = nodes(view.tree, (node) => node.type === 'button' && node.props['aria-label'] === '刷新设备状态与操作记录')[0]
  retryButton.props.onClick()
  await flushAsync()
  view.flush()
  await flushAsync()
  view.flush()
  const recovered = textOf(view.tree)
  assert.match(recovered, /还没有发现设备/)
  assert.match(recovered, /还没有操作记录/)
  assert.match(recovered, /连接设备并操作后/)
  assert.equal(recovered.includes('设备状态读取失败'), false)
  assert.equal(recovered.includes('历史服务异常'), false)
  view.unmount()
  failing.unsubscribe()
  empty.unsubscribe()
})

test('中心页辅助逻辑与样式隔离：状态归一、摘要、历史视图，样式仅在 .ecp-center 作用域内', () => {
  const harness = createRegistrationHarness({ initialShow: false })
  disposeAll(harness)
  const api = harness.exportsObject.__test
  assert.equal(api.CENTER_PANEL_ID, 'easy-control-phone-center')
  assert.equal(api.CENTER_ENTRY_ORDER, 25)
  assert.equal(api.CENTER_PAGE_SIZE, 20)
  assert.equal(api.CENTER_REFRESH_MS, 15000)
  const rows = api.centerDeviceRowsOf(makeStatus())
  assert.equal(rows.length, 3)
  assert.equal(rows[0].name, 'Pixel 9')
  assert.equal(rows[0].label, '投屏中')
  assert.equal(rows[0].tone, 'brand')
  assert.equal(rows[0].online, true)
  assert.equal(rows[1].label, '离线')
  assert.equal(rows[1].tone, 'muted')
  assert.equal(rows[1].online, false)
  assert.equal(rows[2].name, 'iPhone 15')
  assert.equal(rows[2].label, '正在连接')
  const summary = api.centerSummaryOf(makeStatus())
  assert.equal(summary.online, 2)
  assert.equal(summary.streaming, 1)
  assert.equal(summary.historyTotal, 22)
  assert.equal(api.centerSummaryTextOf(summary), '2 台设备在线，1 台正在投屏')
  assert.equal(api.centerSummaryTextOf({ rows: [], online: 0, streaming: 0 }), '尚未发现已连接的设备')
  const failed = api.centerHistoryViewOf({ action: 'tap', ok: false, errorCode: 'E1', summary: '失败', device: { displayName: 'Pixel 9' }, time: Date.now() })
  assert.equal(failed.resultLabel, '失败')
  assert.equal(failed.tone, 'danger')
  assert.match(failed.summary, /错误码 E1/)
  assert.match(failed.subtitle, /Pixel 9/)
  const pending = api.centerHistoryViewOf({ action: 'tap', pending: true, time: Date.now() })
  assert.equal(pending.resultLabel, '进行中')
  assert.equal(pending.tone, 'warn')
  const entry = api.CenterEntryIcon({ size: 22 })
  assert.equal(typeof entry.type, 'function')
  assert.equal(typeof entry.type, 'function')
  assert.equal(entry.props.size, 22)
  assert.equal(api.CenterEntryIcon({}).props.size, 18)
  assert.ok(source.includes('function BrandMark'))
  assert.ok(!source.includes('phonePulse'), '旧入口折线图标不应残留')
  assert.ok(source.includes("const title = () => '易控'"), '右侧页签名称统一为易控')
  assert.ok(!source.includes("const title = () => '手机'"), '旧页签入口名称不应残留')
  // 新样式必须完全隔离在 .ecp-center 作用域内，沿用 DSW 令牌而不是全局覆盖。
  const cssStart = source.indexOf('.ecp-center {')
  const cssEnd = source.indexOf('function mountStyles', cssStart)
  assert.ok(cssStart > 0 && cssEnd > cssStart)
  const css = source.slice(cssStart, cssEnd)
  const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(^|\n|\})\s*([^@{}][^{}]*)\{/g)].map((match) => match[2].trim()).filter(Boolean)
  assert.ok(selectors.length > 20)
  let checked = 0
  for (const selector of selectors) {
    if (selector.startsWith('@')) continue
    if (selector === 'to') continue
    for (const part of selector.split(',')) {
      assert.ok(part.trim().startsWith('.ecp-center') || part.trim().startsWith('.dpm-'), '新增样式只能属于中心或复用的共享手机工作台：' + selector)
      checked += 1
    }
  }
  assert.ok(checked > 30, '应校验实际规则选择器')
  assert.match(css, /--dsw-alias-brand-primary/)
  assert.match(css, /--dsw-alias-bg-layer-1/)
  assert.match(css, /--dsw-alias-label-primary/)
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.equal(source.includes('ctx.layout.selectPanel'), false, '入口只注册槽位，不主动切换面板')
})
test('手机侧栏打开：全局面板占用主区域时切回当前会话，等待真实挂载后再打开手机页签并投递设备', async () => {
  const harness = createCenterHarness()
  const api = harness.vmEnv.exportsObject.__test
  const listeners = new Set()
  let mountedId
  const selected = []
  const right = {
    openTabCalls: [], toggleCalls: 0, expanded: false,
    openTab(kind) { this.openTabCalls.push(kind) },
    mounted: { getSnapshot() { return mountedId }, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) } },
    isExpanded() { return this.expanded },
    toggleExpanded() { this.toggleCalls += 1; this.expanded = !this.expanded }
  }
  const layout = {
    panelInfo: { getSnapshot() { return { activePanelId: selected.length ? selected.at(-1) : api.CENTER_PANEL_ID } } },
    selectPanel(id) { selected.push(id) }
  }
  api.rightSidebarRef.current = right
  api.layoutRef.current = layout
  const view = harness.runtime.mount(api.CenterPanel, {})
  await flushAsync()
  view.flush()
  await flushAsync()
  view.flush()
  const openPixel = () => nodes(view.tree, (node) => node.type === 'button' && node.props['aria-label'] === '查看 Pixel 9 的手机页签')[0]
  openPixel().props.onClick()
  assert.deepEqual(selected, [null], '全局面板下先切回当前会话，不改变会话选择')
  assert.deepEqual(right.openTabCalls, [], '会话表面尚未挂载时不得抢先调用 openTab')
  assert.equal(harness.autoOpenRequests.length, 0)
  assert.equal(right.toggleCalls, 0)
  mountedId = 'session-1'
  for (const fn of [...listeners]) fn()
  assert.deepEqual(right.openTabCalls, ['easy-control-phone'], '挂载完成后只打开一次手机页签')
  assert.equal(listeners.size, 0, '打开后释放挂载订阅')
  assert.equal(harness.vmEnv.timeouts.filter((timer) => !timer.cleared).length, 0, '成功打开后清理超时回退计时器')
  assert.equal(harness.autoOpenRequests.length, 1)
  assert.equal(harness.autoOpenRequests[0].deviceId, 'android:EMU-1')
  assert.equal(harness.autoOpenRequests[0].action, 'center-open')
  // 已回到会话：仅打开手机的按钮直接走既有 openTab，不再切换主面板或追加设备请求。
  buttonWithText(view.tree, '打开手机侧栏').props.onClick()
  assert.deepEqual(selected, [null])
  assert.deepEqual(right.openTabCalls, ['easy-control-phone', 'easy-control-phone'])
  assert.equal(harness.autoOpenRequests.length, 1)
  harness.unsubscribe()
})

test('共享操作台视图：中心内嵌真实渲染同一套全文工具栏，活跃主机唯一并通过接管交接视图', async () => {
  const runtime = createReactRuntime()
  const fetchLog = []
  const activeSessions = new Map()
  const devices = [{ platform: 'android', serial: 'PHONE-A', state: 'device', online: true, deviceName: 'Pixel A' }]
  const fetchImpl = async (url, init = {}) => {
    const path = String(url).replace('/easy-control-phone/api', '')
    fetchLog.push({ path, method: init.method || 'GET' })
    if (path === '/status') return { ok: true, status: 200, json: async () => ({ adb: { ok: true }, ios: { ok: false }, devices, sessions: [...activeSessions.values()], activeId: activeSessions.values().next().value?.deviceId || null }) }
    if (path === '/connect') {
      const { platform, serial } = JSON.parse(init.body)
      const info = { deviceId: platform + ':' + serial, platform, serial, deviceName: serial, state: 'running', tabId: 'easy-control-phone-workspace' }
      activeSessions.set(info.deviceId, info)
      return { ok: true, status: 200, json: async () => ({ ok: true, session: info, activeId: info.deviceId }) }
    }
    if (path === '/disconnect') { activeSessions.clear(); return { ok: true, status: 200, json: async () => ({ ok: true }) } }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  const env = createSandbox({ react: runtime.ReactShim, fetchImpl })
  const api = env.exportsObject.__test
  let timers = 0
  // 真实 React 根独立于入口树：用可控渲染器验证只建一个根，入口只提供宿主槽位。
  const roots = []
  const runtimeRenderer = { createRoot(container) { const record = { container, vnodes: [], renders: 0, unmounts: 0, render(vnode) { this.vnodes.push(vnode); this.renders += 1 }, unmount() { this.unmounts += 1 } }; roots.push(record); return record } }
  const slot = { children: [], className: '', appendChild(node) { if (node.parentNode) node.parentNode.removeChild(node); this.children.push(node); node.parentNode = this; return node }, removeChild(node) { this.children = this.children.filter((x) => x !== node); node.parentNode = null; return node } }
  const runtimeDocument = { createElement() { return { className: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, remove() { this.parentNode?.removeChild(this) }, parentNode: null } } }
  const workspace = api.createPhoneWorkspace({ fetchImpl, runtimeRenderer, runtimeDocument, deferRuntimeUnmount: false, setIntervalImpl: () => ++timers, clearIntervalImpl: () => {}, setTimeoutImpl: () => ++timers, clearTimeoutImpl: () => {} })
  const releaseCenter = workspace.registerHost({ id: 'center', kind: 'center' })
  workspace.setHostVisible('center', true)
  await flushAsync()
  const app = runtime.mount(api.PhoneWorkspaceView, { workspace, hostId: 'center', visible: true, showHistory: false, embedded: true })
  const rootOf = () => app.flush()
  let root = rootOf()
  assert.equal(root.props.className.includes('dpm-panel--embedded'), true)
  assert.equal(root.props['data-owner'], 'true')
  assert.equal(root.props['data-host'], 'center')
  assert.equal(roots.length, 0, '仅显示入口不等于建立运行时根')
  const attachFirst = workspace.attachRuntimeSlot('center', slot)
  assert.equal(roots.length, 1)
  assert.equal(roots[0].renders, 1)
  assert.equal(roots[0].vnodes[0].type, api.PhoneRuntimeLayer, '独立根渲染共享运行时层')
  assert.equal(roots[0].container.className, 'dpm-runtime-root')
  assert.equal(slot.children[0], roots[0].container)
  const connect = buttonWithText(root, '连接')
  assert.ok(connect && connect.props.disabled === false, '中心页应直接提供与侧栏相同的连接入口')
  connect.props.onClick()
  await flushAsync()
  root = rootOf()
  assert.equal(fetchLog.filter((x) => x.path === '/connect').length, 1, '中心点击连接只发一次真实 /connect')
  assert.equal(workspace.getState().sessions.length, 1)
  assert.equal(nodes(root, (node) => node.props?.deviceId === 'android:PHONE-A' && typeof node.props?.register === 'function').length, 0, '入口树不得直接创建第二份 DeviceViewport')
  assert.equal(nodes(root, (node) => node.props?.className === 'dpm-runtime-anchor').length, 1, '活跃入口只提供唯一的运行时挂载槽')
  const layer = runtime.mount(api.PhoneRuntimeLayer, { workspace })
  let viewport = nodes(layer.flush(), (node) => typeof node.type === 'function' && node.props?.deviceId === 'android:PHONE-A' && typeof node.props?.register === 'function')[0]
  assert.ok(viewport, '共享运行时层应实际渲染原 DeviceViewport')
  assert.equal(viewport.props.interactive, true)
  const registration = {}
  viewport.props.register('android:PHONE-A', { send: async () => true }, registration)
  assert.ok(workspace.getState().runtimes)
  const releaseSidebar = workspace.registerHost({ id: 'sidebar:T1', kind: 'sidebar', tabId: 'T1' })
  workspace.setHostVisible('sidebar:T1', true)
  const sideSlot = { children: [], appendChild(node) { if (node.parentNode) node.parentNode.removeChild(node); this.children.push(node); node.parentNode = this; return node }, removeChild(node) { this.children = this.children.filter((x) => x !== node); node.parentNode = null; return node } }
  const attachSidebar = workspace.attachRuntimeSlot('sidebar:T1', sideSlot)
  assert.equal(roots.length, 1, '宿主交接不创建新根')
  assert.equal(roots[0].renders, 1, '运行时只渲染一次，交接不重建 React 根')
  assert.equal(roots[0].container.parentNode, sideSlot, '同一个运行时容器原生搬到活跃槽位')
  assert.equal(slot.children.length, 0)
  root = rootOf()
  assert.equal(root.props['data-owner'], 'false', '侧栏打开后中心显示同步状态且不再是实时视图宿主')
  const isRemoteCard = (node) => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('dpm-remote-card')
  const remote = nodes(root, isRemoteCard)
  assert.equal(remote.length, 1)
  assert.equal(nodes(root, (node) => node.props?.deviceId === 'android:PHONE-A' && typeof node.props?.register === 'function').length, 0, '镜像入口不得挂第二份 DeviceViewport')
  viewport = nodes(layer.flush(), (node) => typeof node.type === 'function' && node.props?.deviceId === 'android:PHONE-A')[0]
  assert.equal(viewport.props.interactive, true, '侧栏持有时继续控制同一引擎')
  const take = buttonWithText(root, '接管画面')
  assert.ok(take, '非活跃入口提供接管按钮')
  take.props.onClick()
  root = rootOf()
  assert.equal(root.props['data-owner'], 'true')
  assert.equal(nodes(root, isRemoteCard).length, 0)
  assert.equal(nodes(root, (node) => node.props?.deviceId === 'android:PHONE-A' && typeof node.props?.register === 'function').length, 0, '接管也不创建第二份运行时')
  assert.equal(roots[0].container.parentNode, slot, '接管把同一容器搬回原入口')
  viewport = nodes(layer.flush(), (node) => typeof node.type === 'function' && node.props?.deviceId === 'android:PHONE-A')[0]
  assert.equal(viewport.props.interactive, true)
  assert.equal(fetchLog.filter((x) => x.path === '/connect').length, 1, '接管不重复连接')
  assert.equal(roots.length, 1)
  assert.equal(roots[0].renders, 1)
  workspace.setHostVisible('center', false)
  rootOf()
  assert.equal(roots[0].container.parentNode, sideSlot, '隐藏后转交仍清除交互标记并搬回侧栏槽位')
  attachFirst()
  assert.equal(roots[0].container.parentNode, sideSlot, '旧槽位清理不得摘除新宿主中的容器')
  assert.equal(roots[0].unmounts, 0)
  attachSidebar()
  assert.equal(roots[0].container.parentNode, null, '清理当前槽位仅摘离 DOM，不卸载运行时')
  assert.equal(roots[0].unmounts, 0)
  releaseSidebar()
  app.unmount()
  layer.unmount()
  assert.equal(roots[0].unmounts, 0, '卸载单个入口不销毁共享运行时')
  releaseCenter()
  await flushAsync()
  assert.equal(roots[0].unmounts, 1, '最终释放才卸载一次运行时根')
});


test('手机侧栏打开：会话始终未挂载时超时回退展开右侧栏，不抛出且不误投设备请求', async () => {
  const harness = createCenterHarness()
  const api = harness.vmEnv.exportsObject.__test
  const selected = []
  const subscriptions = new Set()
  const right = {
    openTabCalls: [], toggleCalls: 0, expanded: false,
    openTab(kind) { this.openTabCalls.push(kind) },
    mounted: { getSnapshot() { return undefined }, subscribe(fn) { subscriptions.add(fn); return () => subscriptions.delete(fn) } },
    isExpanded() { return this.expanded },
    toggleExpanded() { this.toggleCalls += 1; this.expanded = !this.expanded }
  }
  api.rightSidebarRef.current = right
  api.layoutRef.current = { panelInfo: { getSnapshot() { return { activePanelId: api.CENTER_PANEL_ID } } }, selectPanel(id) { selected.push(id) } }
  const view = harness.runtime.mount(api.CenterPanel, {})
  await flushAsync()
  view.flush()
  await flushAsync()
  view.flush()
  buttonWithText(view.tree, '打开手机侧栏').props.onClick()
  assert.deepEqual(selected, [null])
  assert.deepEqual(right.openTabCalls, [])
  assert.equal(right.toggleCalls, 0)
  const fallback = harness.vmEnv.timeouts.find((timer) => timer.ms === 400 && !timer.cleared)
  assert.ok(fallback, '无会话挂载时应安排一次有限时长的回退')
  fallback.fn()
  assert.equal(right.toggleCalls, 1, '超时后回退到原有展开侧栏能力')
  assert.equal(right.expanded, true)
  assert.deepEqual(right.openTabCalls, [], '未成功打开手机页签时不得调用 openTab')
  assert.equal(harness.autoOpenRequests.length, 0, '没有手机面板时不得误投设备连接请求')
  assert.equal(subscriptions.size, 0, '回退后释放挂载订阅')
  harness.unsubscribe()
})
