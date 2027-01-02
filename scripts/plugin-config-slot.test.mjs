// 插件配置入口回归：
// 1) 自动打开投屏开关只注册到已安装插件详情页（plugins.bundle.config），不再出现在 DSH 设置页；
// 2) 详情页组件只渲染一个开关，通过 ConfigForm/ConfigPageForm 的 mutate 原子写回 autoOpenScreenOnAction。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const plain = (value) => JSON.parse(JSON.stringify(value))
const tick = () => new Promise((resolve) => setImmediate(resolve))

/** 小型 React Hook 渲染器：只支持本测试用到的 createElement/useState/useEffect，不依赖浏览器或 React 包。 */
function createHookRuntime() {
  const slots = { states: [], effects: [] }
  let cursor = 0
  let dirty = false
  const ReactShim = {
    createElement(type, props, ...children) {
      const resolved = { ...(props || {}) }
      if (children.length > 0) resolved.children = children.length === 1 ? children[0] : children
      return { type, props: resolved }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in slots.states)) slots.states[index] = typeof initial === 'function' ? initial() : initial
      return [slots.states[index], (next) => {
        const value = typeof next === 'function' ? next(slots.states[index]) : next
        if (Object.is(value, slots.states[index])) return
        slots.states[index] = value
        dirty = true
      }]
    },
    useEffect(fn, deps) {
      const index = cursor++
      const prev = slots.effects[index]
      const changed = !prev || deps === undefined || prev.deps === undefined ||
        deps.length !== prev.deps.length || deps.some((dep, i) => !Object.is(dep, prev.deps[i]))
      slots.effects[index] = { fn, deps: deps === undefined ? undefined : [...deps], pending: changed, cleanup: prev?.cleanup }
    },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(initial) { return { current: initial } }
  }
  function mount(Component, initialProps) {
    let props = initialProps
    let tree = null
    function renderOnce() {
      cursor = 0
      let current = Component(props)
      while (current && typeof current.type === 'function') current = current.type(current.props)
      for (const effect of slots.effects) {
        if (!effect || !effect.pending) continue
        effect.pending = false
        try { effect.cleanup?.() } catch {}
        const cleanup = effect.fn()
        effect.cleanup = typeof cleanup === 'function' ? cleanup : undefined
      }
      tree = current
    }
    function flush() {
      for (let pass = 0; pass < 10; pass += 1) {
        dirty = false
        renderOnce()
        if (!dirty) return tree
      }
      throw new Error('组件渲染未收敛')
    }
    const instance = {
      get tree() { return tree },
      update(nextProps) { props = nextProps; return flush() },
      rerender() { return flush() },
      unmount() { for (const effect of slots.effects) { try { effect?.cleanup?.() } catch {} } }
    }
    instance.update(initialProps)
    return instance
  }
  return { ReactShim, mount }
}

function loadClient() {
  let definition = null
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { definition = def } } },
    document: {},
    console, URL, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval, AbortSignal, performance,
    fetch: async () => ({ ok: false }), navigator: { userAgent: '', platform: 'Win32' }
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(definition && typeof definition.factory === 'function', '客户端应注册到 window.__ModuleLoader__')
  return definition
}

// 用类实例方法模拟真实 ConfigFormController：方法内部依赖 this，取出后裸调用会报 writeGeneration 未定义。
class MockConfigForm {
  constructor(initial = {}, options = {}) {
    this.writeGeneration = 0
    this.snapshot = {
      status: options.status ?? 'ready',
      writable: options.writable ?? true,
      revision: options.revision ?? 1,
      value: { mode: 'adb', ...initial }
    }
    this.listeners = new Set()
    this.calls = []
    this.mutateImpl = options.mutateImpl ?? null
  }
  getSnapshot() { return this.snapshot }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  publish(next) {
    this.snapshot = next
    for (const listener of [...this.listeners]) listener()
  }
  async mutate(ops) {
    this.writeGeneration += 1
    this.calls.push(plain(ops))
    if (this.mutateImpl) return this.mutateImpl(ops)
    if (this.snapshot.writable === false || this.snapshot.status !== 'ready') return false
    let value = this.snapshot.value || {}
    for (const op of ops) {
      if (op.op === 'set' && op.path.length === 1) value = { ...value, [op.path[0]]: op.value }
    }
    this.publish({ ...this.snapshot, revision: this.snapshot.revision + 1, value })
    return true
  }
}
function createMockForm(initial = {}, options = {}) { return new MockConfigForm(initial, options) }

function columns(node, predicate, out = []) {
  if (!node) return out
  if (Array.isArray(node)) { for (const item of node) columns(item, predicate, out); return out }
  if (typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  if (node.props && 'children' in node.props) columns(node.props.children, predicate, out)
  return out
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object') return textOf(node.props?.children)
  return ''
}

function inputByTestId(node, testId) {
  return columns(node, (item) => item.type === 'input' && item.props['data-testid'] === testId)[0]
}

function captureRegistration() {
  const { ReactShim } = createHookRuntime()
  const definition = loadClient()
  const exportsObject = definition.factory((name) => {
    if (name === 'react') return ReactShim
    throw new Error('unexpected require: ' + name)
  })
  const registrations = []
  const injectedSlots = []
  const requestedIds = []
  const configForm = { marker: 'shared-config-form' }
  const configForms = { get(id) { requestedIds.push(id); return configForm } }
  const ctx = {
    effect() { return () => {} },
    inject(dependencies, callback) {
      if (Array.isArray(dependencies) && dependencies.includes('slots') && dependencies.includes('configForms')) {
        callback({
          get(name) { return name === 'configForms' ? configForms : undefined },
          slots: {
            inject(name, registerNow) { injectedSlots.push(name); registerNow() },
            register(options, Component) { registrations.push({ options, Component }); return () => {} }
          }
        })
      }
      return () => {}
    }
  }
  exportsObject.apply(ctx)
  return { registrations, injectedSlots, requestedIds, configForm }
}

test('源码：移除 settings.section/icon 注册，改用 plugins.bundle.config 并保留两个配置开关', () => {
  assert.equal(/['"]settings\.section(?:\.icon)?['"]/.test(source), false, '客户端不得再注册 settings.section 设置分区或其图标')
  assert.equal(source.includes('PhoneSettingsSection'), false, '旧设置页组件应已移除')
  assert.match(source, /const PLUGIN_CONFIG_KEY = 'easy-control-phone'/)
  assert.match(source, /owner\.slots\.inject\('plugins\.bundle\.config', \(\) => register\(\{/)
  assert.match(source, /name: 'plugins\.bundle\.config',\s*\n\s*key: PLUGIN_CONFIG_KEY,/)
  const component = source.slice(source.indexOf('function PhoneBundleConfigPage'), source.indexOf('function apply(ctx)'))
  assert.ok(component.includes("if (view !== 'page') return null"), '只在详情页完整视图渲染，不参与 summary')
  assert.ok(component.includes("toggle('autoOpenScreenOnAction', event.target.checked)"), '自动打开开关触发写入')
  assert.ok(component.includes("toggle('showLeftEntry', event.target.checked)"), '左侧快捷入口开关触发写入')
  assert.ok(component.includes("mutate([{ op: 'set', path: [field], value: next }])"), '通过详情页表单 mutate 提交路径写入')
  assert.equal(component.includes("op: 'unset'"), false)
  assert.equal(component.includes('form.set'), false, '不应继续依赖旧 configForms.set 写法')
  assert.ok(source.includes('autoOpenEnabledRef.current = event.autoOpenScreenOnAction === true'), '运行期 SSE 开关同步逻辑保持不变')
  assert.ok(source.includes('autoOpenEnabledRef.current = event.settings?.autoOpenScreenOnAction === true'), 'SSE ready 同步开关状态保持不变')
})

test('apply 只向 plugins.bundle.config 注册 easy-control-phone 并注入共享 configForm', () => {
  const { registrations, injectedSlots, requestedIds, configForm } = captureRegistration()
  assert.deepEqual(requestedIds, ['easy-control-phone'], '应按包名/命名空间获取共享 ConfigForm')
  assert.deepEqual(injectedSlots, ['plugins.bundle.config'], '不再注入 settings.section 或 settings.section.icon')
  assert.equal(registrations.length, 1)
  const { options, Component } = registrations[0]
  assert.equal(options.name, 'plugins.bundle.config')
  assert.equal(options.key, 'easy-control-phone', 'keyed 槽必须以本包名作为 key')
  assert.equal('id' in options, false, '不应携带 settings.section 使用的 id')
  const injected = options.inject()
  assert.deepEqual(Object.keys(injected), ['configForm'])
  assert.equal(injected.configForm, configForm)
  assert.equal(typeof Component, 'function')
  assert.equal(Component({ view: 'summary', configForm }), null, 'summary 视图不渲染任何内容')
})

test('详情页开关读取配置并通过 mutate 写回 autoOpenScreenOnAction', async () => {
  const { ReactShim, mount } = createHookRuntime()
  const definition = loadClient()
  const exportsObject = definition.factory((name) => {
    if (name === 'react') return ReactShim
    throw new Error('unexpected require: ' + name)
  })
  const registrations = []
  const form = createMockForm({ autoOpenScreenOnAction: false })
  exportsObject.apply({
    effect() { return () => {} },
    inject(dependencies, callback) {
      if (Array.isArray(dependencies) && dependencies.includes('slots') && dependencies.includes('configForms')) {
        callback({
          get(name) { return name === 'configForms' ? { get: (id) => { assert.equal(id, 'easy-control-phone'); return form } } : undefined },
          slots: { inject(name, registerNow) { assert.equal(name, 'plugins.bundle.config'); registerNow() }, register(options, Component) { registrations.push({ options, Component }); return () => {} } }
        })
      }
      return () => {}
    }
  })
  const { Component, options } = registrations[0]
  const view = mount(Component, { view: 'page', configForm: options.inject().configForm })
  const section = view.tree
  assert.equal(section.type, 'section')
  assert.equal(section.props['aria-label'], '易控设置')
  assert.match(textOf(section), /易控 · 快捷入口与侧栏/)
  assert.match(textOf(section), /在左侧快捷入口显示「易控」/)
  assert.match(textOf(section), /操作手机时自动打开侧栏并投屏/)
  let inputs = columns(section, (node) => node.type === 'input')
  assert.equal(inputs.length, 2, '详情页显示左侧入口开关与自动打开开关')
  const entryInput = inputs.find((item) => item.props['data-testid'] === 'setting-showLeftEntry')
  assert.ok(entryInput, '应提供左侧快捷入口开关')
  assert.equal(entryInput.props.type, 'checkbox')
  assert.equal(entryInput.props.role, 'switch')
  assert.equal(entryInput.props.checked, true, 'showLeftEntry 未显式给出时默认显示')
  assert.equal(entryInput.props.disabled, false)
  assert.equal(entryInput.props['aria-label'], '在左侧快捷入口显示「易控」')
  entryInput.props.onChange({ target: { checked: false } })
  await tick()
  view.rerender()
  assert.deepEqual(form.calls[0], [{ op: 'set', path: ['showLeftEntry'], value: false }])
  assert.equal(inputByTestId(view.tree, 'setting-showLeftEntry').props.checked, false)
  assert.match(textOf(view.tree), /已关闭/)
  inputs = columns(view.tree, (node) => node.type === 'input')
  let autoInput = inputs.find((item) => item.props['data-testid'] === 'setting-autoOpenScreenOnAction')
  assert.equal(autoInput.props.type, 'checkbox')
  assert.equal(autoInput.props.role, 'switch')
  assert.equal(autoInput.props.checked, false)
  assert.equal(autoInput.props.disabled, false)
  assert.equal(autoInput.props['aria-label'], '操作手机时自动打开侧栏并投屏')
  autoInput.props.onChange({ target: { checked: true } })
  await tick()
  view.rerender()
  assert.deepEqual(form.calls[1], [{ op: 'set', path: ['autoOpenScreenOnAction'], value: true }], '第二次调用只写回 autoOpenScreenOnAction 一次')
  assert.equal(form.writeGeneration, 2, '调用 mutate 必须保留 ConfigForm 实例接收者')
  autoInput = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(autoInput.props.checked, true, '宿主接受后开关跟随表单快照更新')
  assert.equal(autoInput.props.disabled, false)
  assert.match(textOf(view.tree), /已开启/)
  assert.equal(inputByTestId(view.tree, 'setting-showLeftEntry').props.checked, false, '另一个开关状态不受影响')
  autoInput.props.onChange({ target: { checked: false } })
  await tick()
  view.rerender()
  assert.deepEqual(form.calls[2], [{ op: 'set', path: ['autoOpenScreenOnAction'], value: false }])
  assert.equal(form.writeGeneration, 3, '第三次写入同样保留实例 this')
  assert.equal(inputByTestId(view.tree, 'setting-autoOpenScreenOnAction').props.checked, false)
  assert.match(textOf(view.tree), /已关闭/)
  view.unmount()
  assert.equal(form.listeners.size, 0, '卸载后应取消 ConfigForm 订阅')
})

test('详情页开关：保存中禁用，宿主拒绝、异常与不可用状态均有反馈', async () => {
  const { ReactShim, mount } = createHookRuntime()
  const definition = loadClient()
  const exportsObject = definition.factory((name) => name === 'react' ? ReactShim : (() => { throw new Error('unexpected require: ' + name) })())
  let Component = null
  exportsObject.apply({
    effect() { return () => {} },
    inject(dependencies, callback) {
      if (Array.isArray(dependencies) && dependencies.includes('slots') && dependencies.includes('configForms')) {
        const form = createMockForm({ autoOpenScreenOnAction: false })
        callback({
          get(name) { return name === 'configForms' ? { get: () => form } : undefined },
          slots: { inject(name, registerNow) { registerNow() }, register(options, Registered) { Component = Registered; return () => {} } }
        })
      }
      return () => {}
    }
  })
  // 保存中：Promise 未决时开关禁用且不重复提交
  let finish = null
  const pending = new Promise((resolve) => { finish = resolve })
  const form = createMockForm({ autoOpenScreenOnAction: false }, { mutateImpl: () => pending })
  let view = mount(Component, { view: 'page', configForm: form })
  let input = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  input.props.onChange({ target: { checked: true } })
  view.rerender()
  input = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(input.props.disabled, true, '保存过程中开关应禁用')
  assert.equal(input.props.checked, false)
  input.props.onChange({ target: { checked: false } })
  await tick()
  assert.equal(form.calls.length, 1, '保存中不得重复提交')
  finish(true)
  await tick()
  view.rerender()
  input = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(input.props.disabled, false)
  assert.match(textOf(view.tree), /已开启/)
  view.unmount()
  // 宿主拒绝：保留旧值并提示
  const rejected = createMockForm({ autoOpenScreenOnAction: false }, { mutateImpl: async () => false })
  view = mount(Component, { view: 'page', configForm: rejected })
  inputByTestId(view.tree, 'setting-autoOpenScreenOnAction').props.onChange({ target: { checked: true } })
  await tick()
  view.rerender()
  assert.equal(inputByTestId(view.tree, 'setting-autoOpenScreenOnAction').props.checked, false)
  assert.match(textOf(view.tree), /保存被宿主拒绝/)
  assert.equal(inputByTestId(view.tree, 'setting-autoOpenScreenOnAction').props.disabled, false)
  view.unmount()
  // 传输异常：显示错误消息并恢复可操作
  const failing = createMockForm({ autoOpenScreenOnAction: false }, { mutateImpl: async () => { throw new Error('网络中断') } })
  view = mount(Component, { view: 'page', configForm: failing })
  inputByTestId(view.tree, 'setting-autoOpenScreenOnAction').props.onChange({ target: { checked: true } })
  await tick()
  view.rerender()
  assert.match(textOf(view.tree), /网络中断/)
  assert.equal(inputByTestId(view.tree, 'setting-autoOpenScreenOnAction').props.disabled, false)
  view.unmount()
  // 不可用：禁用并显示说明
  const unavailable = createMockForm({}, { status: 'unavailable', writable: false })
  view = mount(Component, { view: 'page', configForm: unavailable })
  input = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(input.props.disabled, true)
  assert.match(textOf(view.tree), /当前宿主未提供可写的插件设置命名空间/)
  view.unmount()
})

test('详情页开关：订阅表单快照刷新，兼容页面传入 form.state/form.mutate', async () => {
  const { ReactShim, mount } = createHookRuntime()
  const definition = loadClient()
  const exportsObject = definition.factory((name) => name === 'react' ? ReactShim : (() => { throw new Error('unexpected require: ' + name) })())
  let Component = null
  let injectedForm = null
  const form = createMockForm({ autoOpenScreenOnAction: false })
  injectedForm = form
  exportsObject.apply({
    effect() { return () => {} },
    inject(dependencies, callback) {
      if (Array.isArray(dependencies) && dependencies.includes('slots') && dependencies.includes('configForms')) {
        callback({
          get(name) { return name === 'configForms' ? { get: () => injectedForm } : undefined },
          slots: { inject(name, registerNow) { registerNow() }, register(options, Registered) { Component = Registered; return () => {} } }
        })
      }
      return () => {}
    }
  })
  // 注入的 ConfigForm：先 loading，随后宿主推送 ready 和开启值
  const reactive = createMockForm({}, { status: 'loading', writable: false })
  const view = mount(Component, { view: 'page', configForm: reactive })
  let input = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(input.props.disabled, true, 'loading 时禁用')
  assert.equal(input.props.checked, false)
  reactive.publish({ status: 'ready', writable: true, revision: 2, value: { autoOpenScreenOnAction: true } })
  view.rerender()
  input = inputByTestId(view.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(input.props.checked, true, '外部配置更新后开关同步')
  assert.equal(input.props.disabled, false)
  view.unmount()
  // 页面按契约传入 form: { state, mutate } 时无需注入 configForm 也可用
  let pageState = { status: 'ready', writable: true, revision: 7, value: { autoOpenScreenOnAction: false } }
  const pageCalls = []
  const pageForm = {
    get state() { return pageState },
    mutate: async (ops) => {
      pageCalls.push(plain(ops))
      pageState = { ...pageState, revision: pageState.revision + 1, value: { ...pageState.value, autoOpenScreenOnAction: ops[0].value } }
      return true
    }
  }
  const pageView = mount(Component, { view: 'page', form: pageForm })
  input = inputByTestId(pageView.tree, 'setting-autoOpenScreenOnAction')
  assert.equal(input.props.checked, false)
  assert.equal(input.props.disabled, false)
  input.props.onChange({ target: { checked: true } })
  await tick()
  pageView.update({ view: 'page', form: pageForm })
  assert.deepEqual(pageCalls, [[{ op: 'set', path: ['autoOpenScreenOnAction'], value: true }]])
  assert.equal(inputByTestId(pageView.tree, 'setting-autoOpenScreenOnAction').props.checked, true)
  assert.match(textOf(pageView.tree), /已开启/)
  pageView.unmount()
})
