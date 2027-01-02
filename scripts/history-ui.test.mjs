// 操作历史界面增强与预设工具栏布局回归：
// 1) 历史请求控制器：清除/轮询竞态的真实异步行为（Promise + 桩 fetch，不触网、不触碰真实历史）；
// 2) 客户端源码中的拖拽、键盘、折叠、内联二次确认清除与工具栏网格静态约束。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))

let cachedClientTest = null
function getClientTest() {
  if (cachedClientTest) return cachedClientTest
  let definition = null
  const windowObject = {
    __ModuleLoader__: { load(def) { definition = def } },
    location: { protocol: 'http:', host: '127.0.0.1:58389' },
    addEventListener() {}, removeEventListener() {},
    setTimeout, clearTimeout
  }
  const documentObject = {
    addEventListener() {}, removeEventListener() {},
    documentElement: { classList: { add() {}, remove() {} } },
    head: { appendChild() {} }, body: { appendChild() {} },
    createElement() { return { style: {}, setAttribute() {}, appendChild() {} } },
    querySelector() { return null }
  }
  const sandbox = {
    window: windowObject, document: documentObject, console, URLSearchParams, URL,
    setTimeout, clearTimeout, setInterval, clearInterval, AbortSignal, performance,
    fetch: async () => ({ ok: false }), navigator: { userAgent: '', platform: 'Win32' }
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(definition && typeof definition.factory === 'function', 'client 模块应注册到 window.__ModuleLoader__')
  const ReactStub = new Proxy({ createElement: () => null }, { get: (target, key) => (key in target ? target[key] : () => {}) })
  const exportsObject = definition.factory((name) => { if (name === 'react') return ReactStub; throw new Error('unexpected require: ' + name) })
  assert.ok(exportsObject && exportsObject.__test, '应导出 __test')
  // vm 新上下文里的数组/对象原型与测试 realm 不同；把控制器快照与 onChange 状态归一化为普通 JSON 值。
  const rawCreate = exportsObject.__test.createHistoryController
  cachedClientTest = {
    ...exportsObject.__test,
    createHistoryController: (options = {}) => {
      const rawOnChange = options.onChange
      const controller = rawCreate({
        ...options,
        onChange: typeof rawOnChange === 'function' ? (state) => rawOnChange(plain(state)) : rawOnChange
      })
      return { ...controller, getSnapshot: () => plain(controller.getSnapshot()) }
    }
  }
  return cachedClientTest
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function extractCss() {
  const matched = source.match(/const CSS = `([\s\S]*?)`\n\n    function mountStyles/)
  assert.ok(matched, '应能从 client.js 提取 CSS 模板')
  return matched[1]
}

test('历史控制器：GET 读取状态与较旧读取响应不覆盖较新结果', async () => {
  const api = getClientTest()
  let step = 0
  const calls = []
  const changes = []
  const controller = api.createHistoryController({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method, cache: init?.cache })
      step += 1
      if (step === 1) return jsonResponse(200, { records: [{ id: 'r1', action: 'tap' }], enabled: true })
      if (step === 2) return jsonResponse(500, { error: '历史文件损坏' })
      if (step === 3) return jsonResponse(200, { records: [{ id: 'r2', action: 'swipe' }], enabled: false })
      return jsonResponse(500, {})
    },
    onChange: (state) => changes.push(state)
  })
  assert.deepEqual(controller.getSnapshot(), { records: [], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false })
  await controller.load()
  assert.deepEqual(calls[0], { url: '/easy-control-phone/api/history?limit=500&offset=0', method: 'GET', cache: 'no-store' })
  assert.deepEqual(controller.getSnapshot(), {
    records: [{ id: 'r1', action: 'tap' }], total: 1, enabled: true, loading: false, loadingMore: false, error: '', clearing: false
  })
  assert.ok(changes.some((state) => state.loading === true), '请求开始时进入加载态')
  assert.equal(changes.at(-1).loading, false)

  // HTTP 错误：保留上一次读取成功的记录，并把错误暴露给界面
  await controller.load()
  assert.equal(controller.getSnapshot().records[0].id, 'r1', '读取失败不应清空旧记录')
  assert.equal(controller.getSnapshot().error, '历史文件损坏')
  assert.equal(controller.getSnapshot().loading, false)

  // 下次成功可清空错误并更新 enabled
  await controller.load()
  assert.deepEqual(controller.getSnapshot(), {
    records: [{ id: 'r2', action: 'swipe' }], total: 1, enabled: false, loading: false, loadingMore: false, error: '', clearing: false
  })
  // 错误响应缺少 error 字段时给出带状态码的中文错误
  step = 4
  await controller.load()
  assert.match(controller.getSnapshot().error, /历史读取失败（500）/)

  // 连续两次 load：先发出的旧请求后返回，不得覆盖后发出的新结果
  const slow = deferred()
  const fast = deferred()
  let raceCalls = 0
  const racing = api.createHistoryController({
    fetchImpl: () => {
      raceCalls += 1
      return raceCalls === 1 ? slow.promise : fast.promise
    },
    onChange: () => {}
  })
  const first = racing.load()
  const second = racing.load()
  assert.equal(raceCalls, 2)
  assert.equal(racing.getSnapshot().loading, true)
  fast.resolve(jsonResponse(200, { records: [{ id: 'new' }], enabled: true }))
  await second
  assert.equal(racing.getSnapshot().records[0].id, 'new')
  assert.equal(racing.getSnapshot().loading, false)
  slow.resolve(jsonResponse(200, { records: [{ id: 'old' }], enabled: true }))
  await first
  assert.equal(racing.getSnapshot().records[0].id, 'new', '旧响应不得覆盖新结果')
  assert.equal(racing.getSnapshot().loading, false)
})

test('历史控制器：清除成功需 response.ok 且 JSON ok:true；各类失败保留记录并显示错误', async () => {
  const api = getClientTest()
  let mode = 'ok'
  let cleared = false
  const requests = []
  const events = []
  const controller = api.createHistoryController({
    fetchImpl: async (url, init) => {
      requests.push({ url, method: init?.method })
      if (init?.method === 'DELETE') {
        if (mode === 'httpFail') return jsonResponse(500, { ok: false, error: '磁盘只读' })
        if (mode === 'httpFailNoBody') return jsonResponse(500, {})
        if (mode === 'okFalse') return jsonResponse(200, { ok: false, cleared: false, error: '未写入' })
        if (mode === 'missingOk') return jsonResponse(200, { cleared: true })
        if (mode === 'badJson') return { ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } }
        if (mode === 'network') throw new Error('network down')
        cleared = true
        return jsonResponse(200, { ok: true, cleared: true })
      }
      return jsonResponse(200, { records: cleared ? [] : [{ id: 'r1', action: 'tap' }, { id: 'r2', action: 'swipe' }], enabled: false })
    },
    onChange: (state) => events.push(state)
  })
  await controller.load()
  assert.equal(controller.getSnapshot().records.length, 2)
  assert.equal(controller.getSnapshot().enabled, false)

  const failures = [
    ['httpFail', '磁盘只读'],
    ['httpFailNoBody', '清除历史失败（500）'],
    ['okFalse', '未写入'],
    ['missingOk', '清除历史失败：服务端未确认清除'],
    ['badJson', '清除历史失败：服务端未确认清除'],
    ['network', 'network down']
  ]
  for (const [caseMode, expectedError] of failures) {
    mode = caseMode
    const ok = await controller.clear()
    assert.equal(ok, false, caseMode + ' 应返回 false')
    const snapshot = controller.getSnapshot()
    assert.equal(snapshot.records.length, 2, caseMode + ' 失败时必须保留现有记录')
    assert.equal(snapshot.error, expectedError, caseMode + ' 应显示对应错误')
    assert.equal(snapshot.clearing, false, caseMode + ' 结束后退出清除中状态')
    assert.equal(snapshot.loading, false)
    assert.equal(snapshot.enabled, false, caseMode + ' 不应丢失历史开关状态')
  }
  assert.ok(events.some((state) => state.clearing === true), '清除期间通知 clearing=true')

  // 成功清除：DELETE /easy-control-phone/api/history，records 清空、error 清空、enabled 保留
  mode = 'ok'
  const before = events.length
  assert.equal(await controller.clear(), true)
  assert.deepEqual(requests.at(-1), { url: '/easy-control-phone/api/history', method: 'DELETE' })
  assert.deepEqual(controller.getSnapshot(), { records: [], total: 0, enabled: false, loading: false, loadingMore: false, error: '', clearing: false })
  const after = events.slice(before)
  assert.ok(after.some((state) => state.clearing === true), '清除开始进入 clearing 状态')
  assert.deepEqual(after.at(-1), { records: [], total: 0, enabled: false, loading: false, loadingMore: false, error: '', clearing: false })

  // 清除后的轮询从服务器得到空列表并保持空状态
  await controller.load()
  assert.deepEqual(controller.getSnapshot().records, [])
  assert.equal(controller.getSnapshot().error, '')
})

test('历史控制器：清除竞态——清除期间跳过轮询，成功前后在途旧 GET 均不写回旧列表', async () => {
  const api = getClientTest()

  // 场景 A：清除在途时，先发出的轮询 GET 返回旧列表；DELETE 成功后才返回的旧 GET 也返回旧列表
  let getCalls = 0
  let deleteCalls = 0
  const firstPoll = deferred()
  const secondPoll = deferred()
  const deleteGate = deferred()
  const events = []
  const controller = api.createHistoryController({
    fetchImpl: (url, init) => {
      if (init?.method === 'DELETE') {
        deleteCalls += 1
        return deleteGate.promise
      }
      getCalls += 1
      if (getCalls === 1) return Promise.resolve(jsonResponse(200, { records: [{ id: 'keep' }], enabled: true }))
      if (getCalls === 2) return firstPoll.promise
      if (getCalls === 3) return secondPoll.promise
      return Promise.resolve(jsonResponse(200, { records: [], enabled: true }))
    },
    onChange: (state) => events.push(state)
  })
  await controller.load()
  assert.deepEqual(controller.getSnapshot().records.map((record) => record.id), ['keep'])

  const pollingA = controller.load() // 清除前的轮询 GET 挂起
  const pollingB = controller.load() // 再发一次，成为清除前最新请求
  assert.equal(getCalls, 3)
  const clearingPromise = controller.clear()
  assert.equal(deleteCalls, 1)
  assert.equal(controller.getSnapshot().clearing, true)

  // 清除期间的轮询直接跳过：不多发 GET、不覆盖 clearing 状态
  await controller.load()
  assert.equal(getCalls, 3, 'clearing 期间不发起新的 GET')
  assert.equal(controller.getSnapshot().clearing, true)

  // 在途旧 GET 返回旧记录：被丢弃；现有记录仍保留到 DELETE 真正成功
  firstPoll.resolve(jsonResponse(200, { records: [{ id: 'stale-1' }], enabled: true }))
  await pollingA
  assert.deepEqual(controller.getSnapshot().records.map((record) => record.id), ['keep'], '清除在途时旧轮询响应不得覆盖当前列表')
  assert.equal(controller.getSnapshot().clearing, true)

  // DELETE 成功立即清空；此时旧 GET 还没来得及返回
  deleteGate.resolve(jsonResponse(200, { ok: true, cleared: true }))
  assert.equal(await clearingPromise, true)
  assert.deepEqual(controller.getSnapshot(), { records: [], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false })
  assert.equal(events.at(-1).records.length, 0)

  // 清除成功后才返回的另一条旧 GET 同样不能把旧列表写回
  secondPoll.resolve(jsonResponse(200, { records: [{ id: 'stale-2' }], enabled: true }))
  await pollingB
  assert.deepEqual(controller.getSnapshot().records, [], '清除成功后旧 GET 即使随后返回也不得写回')
  assert.equal(controller.getSnapshot().error, '')
  assert.equal(controller.getSnapshot().loading, false)

  // 清除完成后的新轮询可正常写入服务端当前（空）结果
  await controller.load()
  assert.deepEqual(controller.getSnapshot().records, [])
  assert.equal(getCalls, 4)
})

test('历史控制器：清除失败时保留记录、丢弃旧轮询且后续轮询可恢复；重复清除不重复发 DELETE', async () => {
  const api = getClientTest()

  // 场景 B：清除失败，在途旧 GET 不写回，后续轮询恢复更新
  const stale = deferred()
  let getCalls = 0
  const failing = api.createHistoryController({
    fetchImpl: (url, init) => {
      if (init?.method === 'DELETE') return Promise.resolve(jsonResponse(500, { ok: false, error: '磁盘只读' }))
      getCalls += 1
      if (getCalls === 1) return Promise.resolve(jsonResponse(200, { records: [{ id: 'keep' }], enabled: true }))
      if (getCalls === 2) return stale.promise
      return Promise.resolve(jsonResponse(200, { records: [{ id: 'latest' }], enabled: true }))
    },
    onChange: () => {}
  })
  await failing.load()
  const oldPoll = failing.load()
  assert.equal(await failing.clear(), false)
  assert.deepEqual(failing.getSnapshot().records.map((record) => record.id), ['keep'])
  assert.equal(failing.getSnapshot().error, '磁盘只读')
  stale.resolve(jsonResponse(200, { records: [{ id: 'stale' }], enabled: true }))
  await oldPoll
  assert.deepEqual(failing.getSnapshot().records.map((record) => record.id), ['keep'], '清除失败后旧轮询也不得覆盖')
  assert.equal(failing.getSnapshot().error, '磁盘只读')
  assert.equal(failing.getSnapshot().loading, false)
  await failing.load()
  assert.deepEqual(failing.getSnapshot().records.map((record) => record.id), ['latest'], '下一次轮询正常恢复')
  assert.equal(failing.getSnapshot().error, '')

  // 场景 C：清除在途时重复调用不重复发 DELETE，完成后只清一次
  let deleteCalls = 0
  const deleteGate = deferred()
  const retrying = api.createHistoryController({
    fetchImpl: (url, init) => {
      if (init?.method === 'DELETE') {
        deleteCalls += 1
        return deleteGate.promise
      }
      return Promise.resolve(jsonResponse(200, { records: [{ id: 'keep' }], enabled: true }))
    },
    onChange: () => {}
  })
  await retrying.load()
  const firstClear = retrying.clear()
  const secondResult = await retrying.clear()
  assert.equal(secondResult, false, '清除在途时第二次 clear 应直接返回 false')
  assert.equal(deleteCalls, 1, '清除在途时不得重复发送 DELETE')
  deleteGate.resolve(jsonResponse(200, { ok: true, cleared: true }))
  assert.equal(await firstClear, true)
  assert.deepEqual(retrying.getSnapshot().records, [])

  // 场景 D：第一次 DELETE 失败后可重试成功
  let attempts = 0
  const flaky = api.createHistoryController({
    fetchImpl: async (url, init) => {
      if (init?.method === 'DELETE') {
        attempts += 1
        if (attempts === 1) return jsonResponse(500, { error: '临时失败' })
        return jsonResponse(200, { ok: true, cleared: true })
      }
      return jsonResponse(200, { records: [{ id: 'keep' }], enabled: true })
    },
    onChange: () => {}
  })
  await flaky.load()
  assert.equal(await flaky.clear(), false)
  assert.equal(flaky.getSnapshot().records.length, 1)
  assert.equal(flaky.getSnapshot().error, '临时失败')
  assert.equal(await flaky.clear(), true)
  assert.equal(attempts, 2)
  assert.deepEqual(flaky.getSnapshot(), { records: [], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false })
})

test('历史面板源码：拖拽手柄、指针事件与清理、键盘可访问性与持久化接线', () => {
  const css = extractCss()
  assert.match(source, /role: 'separator'/)
  assert.match(source, /'aria-orientation': 'horizontal'/)
  assert.match(source, /'aria-valuemin': HISTORY_HEIGHT_MIN/)
  assert.match(source, /'aria-valuemax': historyMaxHeight/)
  assert.match(source, /'aria-valuenow': effectiveHeight/)
  assert.match(source, /'aria-valuetext':/)
  assert.match(source, /tabIndex: 0/)
  assert.match(source, /onPointerDown: handleGripPointerDown/)
  assert.match(source, /onKeyDown: handleGripKeyDown/)
  assert.match(source, /onDoubleClick: \(\) => toggleCollapsed\(\)/)
  assert.match(source, /'aria-label': '调整操作历史高度'/)
  // 指针捕获 + window 级 move/up/cancel 监听 + 卸载清理
  assert.match(source, /target\?\.setPointerCapture\?\.\(pointerId\)/)
  assert.match(source, /target\?\.releasePointerCapture\?\.\(pointerId\)/)
  assert.match(source, /window\.addEventListener\?\.\('pointermove', move, \{ passive: false \}\)/)
  assert.match(source, /window\.addEventListener\?\.\('pointerup', finish\)/)
  assert.match(source, /window\.addEventListener\?\.\('pointercancel', cancel\)/)
  assert.match(source, /window\.removeEventListener\?\.\('pointermove', move\)/)
  assert.match(source, /window\.removeEventListener\?\.\('pointerup', finish\)/)
  assert.match(source, /window\.removeEventListener\?\.\('pointercancel', cancel\)/)
  assert.match(source, /stopHistoryDragRef\.current\?\.\(\)/, '卸载或重新拖动前应清理旧监听')
  assert.match(source, /document\.body\.style\.userSelect = 'none'/, '拖动期间禁止选中文本')
  assert.match(source, /document\.body\.style\.userSelect = previousUserSelect/, '拖动结束/卸载恢复文本选择')
  assert.match(source, /const preview = \(next\) => applyHistoryPanel\(\{ height: null, ratio: next \/ Math\.max\(1, maxHeightRef\.current\) \}, false\)/, '拖动中实时更新共享预览但不逐帧写存储')
  assert.match(source, /applyHistoryPanel\(\{ height: null, ratio: next \/ Math\.max\(1, maxHeightRef\.current\) \}\)/, '拖动结束只合并高度比例，不覆盖最新折叠值')
  assert.match(source, /applyHistoryPanel\(\{ height: startPanel\.height, ratio: startPanel\.ratio \}, false\)/, '取消只撤销瞬时高度预览且不写存储')
  assert.match(source, /event\.button !== undefined && event\.button !== 0 && event\.pointerType !== 'touch'/, '忽略右键/中键但支持触屏')
  // 键盘步进与 Home/End/Enter 折叠
  assert.match(source, /stepHistoryHeight\(heightRef\.current, key, maxHeightRef\.current\)/)
  assert.match(source, /key === 'ArrowUp' \|\| key === 'ArrowDown'/)
  // 组件订阅模块内唯一偏好；存储只在共享更新且 persist 时写。
  assert.ok(source.includes("const historyPanel = useHistoryPanelPreference()"), "共享偏好 Hook")
  assert.ok(source.includes("if (persist) saveHistoryPanelState(next)"))
  assert.ok(source.includes("applyHistoryPanel((base) => ({ collapsed: typeof force === 'boolean' ? force : !base.collapsed }))"), "切换在最新共享快照上计算")
  assert.match(source, /if \(persist\) saveHistoryPanelState\(next\)/)
  assert.match(source, /const HISTORY_PANEL_KEY = 'easy-control-phone:history-panel:v1'/)
  // 样式：拖拽手柄视觉与滚动列表
  assert.match(css, /\.dpm-history__grip \{[^}]*cursor: row-resize;[^}]*touch-action: none;[^}]*user-select: none;[^}]*\}/)
  assert.match(css, /\.dpm-history__grip::before \{[^}]*height: 4px; border-radius: 999px; background: rgba\(127,127,127,\.45\)/)
  assert.match(css, /\.dpm-history__grip:hover::before, \.dpm-history__grip:focus-visible::before, \.dpm-history--dragging \.dpm-history__grip::before \{[^}]*background: var\(--dsw-alias-brand-primary/)
  assert.match(css, /\.dpm-history__grip:focus-visible \{[^}]*outline:/)
  assert.match(css, /\.dpm-history__list \{[^}]*min-height: 0;[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;[^}]*\}/)
  assert.ok(!/\.dpm-history__list \{[^}]*max-height:\s*260px/.test(css), '列表高度由拖拽状态控制，不再固定 260px')
  assert.ok(source.includes("'aria-label': `操作记录，共 ${list.length} 条`") && source.includes("style: { height: `${effectiveHeight}px` }"))
  // 面板可视高度约束与 aria 数值一致
  assert.match(source, /historyHeightBounds\(panelHeight\)\.max/)
  assert.match(source, /const effectiveHeight = clampHistoryHeight\(historyPanel\.height == null \? Math\.round\(historyMaxHeight \* historyPanel\.ratio\) : historyPanel\.height, historyMaxHeight\)/)
  assert.match(source, /if \(panel && typeof ResizeObserver !== 'undefined'\)/)
})

test('历史面板源码：折叠到底部、计数与筛选保留、内联二次确认清除及状态接线', () => {
  const css = extractCss()
  // 折叠按钮与标题栏
  assert.match(source, /'data-testid': 'history-toggle'/)
  assert.match(source, /'aria-expanded': !collapsed/)
  assert.match(source, /'aria-label': toggleLabel/)
  assert.match(source, /const toggleLabel = collapsed \? '展开操作历史' : '折叠操作历史'/)
  assert.match(source, /'data-collapsed': collapsed \? 'true' : 'false'/)
  assert.match(source, /'data-testid': 'phone-history'/)
  assert.match(source, /'aria-label': '操作历史'/)
  assert.match(source, /'data-action': record\.action/)
  assert.match(source, /'data-device-id': record\.device\?\.deviceId \|\| ''/)
  assert.match(source, /const titleText = `操作历史（\$\{list\.length\}/)
  assert.match(source, /toggleCollapsed\(\)/, '手柄双击/键盘/按钮都复用折叠切换')
  // 折叠态只保留标题栏，正文控件、确认、错误、空态、列表与页脚不渲染。
  assert.match(css, /\.dpm-history--collapsed \{ gap: 4px; padding-top: 6px; \}/)
  assert.match(css, /\.dpm-history--collapsed \.dpm-history__filters, \.dpm-history--collapsed \.dpm-history__list, \.dpm-history--collapsed \.dpm-history__empty \{ display: none; \}/)
  assert.match(css, /\.dpm-history--dragging \{ user-select: none; -webkit-user-select: none; \}/)
  assert.match(source, /!collapsed \? h\('div', \{\s*key: 'grip'/, '折叠时卸载拖拽手柄，不额外占行')
  assert.ok(source.includes("!collapsed ? h('div', { key: 'actions', className: 'dpm-history__actions' }"), '折叠时不渲染刷新清除')
  assert.ok(source.includes("!collapsed && clearConfirming ? h('div'"), '折叠时清除确认不可见也不可聚焦')
  assert.ok(source.includes("!collapsed ? h('div', { key: 'filters', className: 'dpm-history__filters' }"), '折叠时筛选搜索不渲染')
  assert.ok(source.includes("!collapsed && error ? h('div', { key: 'error'"), '折叠时错误提示不渲染')
  assert.ok(source.includes("!collapsed && enabled && !error && list.length === 0 ? h('div', { key: 'empty'"), '折叠时空态提示不渲染')
  assert.ok(source.includes("!collapsed && list.length > 0 ? h('ul', { key: 'list'"), '折叠时列表不渲染')
  assert.ok(source.includes("!collapsed && (safeRecords.length > 0 || loadingMore) ? h('div', { key: 'foot'"), '折叠时不渲染页脚')
  // 清除按钮与内联二次确认（不使用原生 confirm）
  assert.match(source, /'data-testid': 'history-clear'/)
  assert.match(source, /'data-testid': 'history-clear-confirm-row'/)
  assert.match(source, /'data-testid': 'history-clear-confirm'/)
  assert.match(source, /'data-testid': 'history-clear-cancel'/)
  assert.match(source, /'aria-label': '确认清除操作历史'/)
  assert.match(source, /'aria-label': '取消清除操作历史'/)
  assert.match(source, /确认清除全部 \$\{safeRecords\.length\} 条操作历史？此操作不可撤销/)
  assert.match(source, /onClick: \(\) => setClearConfirming\(\(prev\) => !prev\)/, '首次点击只切换确认态')
  assert.match(source, /onClick: confirmClear/, '确认按钮才调用清除')
  assert.match(source, /const confirmClear = async \(\) => \{\s*if \(clearing\) return/)
  assert.match(source, /disabled: clearing \|\| safeRecords\.length === 0/, '无记录或正在清除时禁用清除按钮')
  assert.match(source, /disabled: loading \|\| clearing/, '清除期间禁用刷新')
  assert.ok(!/window\.confirm\s*\(/.test(source), '不得使用 window.confirm')
  assert.ok(!/(?:^|[^\w.])confirm\s*\(/.test(source), '不得调用浏览器原生 confirm()')
  // 共享 Hook 持有控制器；两侧都只消费同一份状态与操作。
  assert.match(source, /function usePhoneHistoryFeed\(\{ visible = true, pollMs = 5000 \} = \{}\)/)
  assert.match(source, /const \[feed, setFeed\] = useState\(\{ records: \[\], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false \}\)/)
  assert.match(source, /controllerRef\.current = createHistoryController\(\{ onChange: setFeed \}\)/)
  assert.match(source, /const refresh = useCallback\(\(\) => controller\.load\(\), \[controller\]\)/)
  assert.match(source, /const loadMore = useCallback\(\(\) => controller\.loadMore\(\), \[controller\]\)/)
  assert.match(source, /const clear = useCallback\(\(\) => controller\.clear\(\), \[controller\]\)/)
  assert.match(source, /void controller\.load\(\)/)
  assert.match(source, /void controller\.load\(\)\n\s*\}, pollMs\)/)
  assert.match(source, /onRefresh: feed\.refresh, onLoadMore: feed\.loadMore, onClear: feed\.clear/)
  assert.match(source, /const \[filter, setFilter\] = useState\(\{ device: 'all', action: 'all', source: 'all', category: 'all', result: 'all', query: '' \}\)/)
  // 控制器实现：DELETE 接口、响应校验、成功清空/失败保留
  assert.match(source, /await doFetch\(\`\$\{BASE\}\/history\`, \{ method: 'DELETE', cache: 'no-store' \}\)/)
  assert.ok(source.includes("if (!response.ok) throw new Error(data?.error ?? `清除历史失败（${response.status}）`)"))
  assert.match(source, /if \(data\?\.ok !== true\) throw new Error\(data\?\.error \?\? '清除历史失败：服务端未确认清除'\)/)
  assert.match(source, /state = \{ \.\.\.state, records: \[\], total: 0, error: '', loading: false, loadingMore: false, clearing: false \}/)
  assert.match(source, /if \(clearing\) return false/)
  assert.match(source, /clearing = true\s*\n\s*pending = false\s*\n\s*seq \+= 1\s*\n\s*patch\(\{ clearing: true, error: '' \}\)/)
  assert.match(source, /if \(clearing\) return false\s*\n\s*return readPage\(0, false\)/, '清除期间跳过轮询 GET')
  assert.match(source, /if \(clearing \|\| requestSeq !== seq\) return false/, '旧 GET 响应被丢弃')
  // 筛选条件由 PhoneHistory 自持：两侧共享，清除只清记录，不重置筛选。
  assert.match(source, /const onFilter = useCallback\(\(next\) => setFilter\(\(prev\) => \(\{ \.\.\.prev, \.\.\.next \}\)\), \[\]\)/)
  assert.match(source, /暂无匹配的操作历史/)
  assert.match(source, /正在读取操作历史/)
})

test('预设工具栏源码：Android/iOS 按钮全部保留且顺序不变，配对/手填地址表单独立于按钮流', () => {
  const android = source.match(/const TOOL_GROUPS = \[[\s\S]*?\n    \]/)
  const ios = source.match(/const IOS_TOOL_GROUPS = \[[\s\S]*?\n    \]/)
  assert.ok(android && ios, '应保留 TOOL_GROUPS 与 IOS_TOOL_GROUPS 定义')
  const androidFragments = [
    "['返回', { kind: 'back' }]", "['Home', { kind: 'key', keycode: 3 }]", "['任务', { kind: 'key', keycode: 187 }]",
    "['音量-', { kind: 'key', keycode: 25 }]", "['音量+', { kind: 'key', keycode: 24 }]",
    "['电源', { kind: 'power' }]", "['旋转', { kind: 'rotate' }]", "['通知', { kind: 'notifications' }]",
    "['全屏', { kind: 'fullscreen' }]"
  ]
  const ordered = (fragments, text, platform) => {
    let from = 0
    for (const fragment of fragments) {
      const at = text.indexOf(fragment, from)
      assert.ok(at >= 0, platform + '工具栏缺少按钮定义或顺序错误：' + fragment)
      from = at + fragment.length
    }
  }
  ordered(androidFragments, android[0], '安卓')
  const iosFragments = [
    "['Home', { kind: 'home' }]", "['任务', { kind: 'app-switcher' }]",
    "['音量-', { kind: 'volume-down' }]", "['音量+', { kind: 'volume-up' }]",
    "['电源', { kind: 'power' }]", "['旋转', { kind: 'rotate' }]", "['通知', { kind: 'notifications' }]",
    "['控制', { kind: 'control-center' }]", "['全屏', { kind: 'fullscreen' }]"
  ]
  ordered(iosFragments, ios[0], 'iOS')
  // 按钮渲染辅助的业务逻辑、title/aria/onClick/文字与 iOS 旋转动态文案保持
  assert.match(source, /title: displayLabel/)
  assert.match(source, /const displayLabel = activePlatform === 'ios' && message\.kind === 'rotate'\s+\? \(Math\.abs\(activeRotation % 180\) === 90 \? '切竖屏' : '切横屏'\)/)
  assert.match(source, /disabled: !activeRunning \|\| \(activePlatform === 'ios' && iosToolBusy && \['app-switcher', 'rotate'\]\.includes\(message\.kind\)\)/)
  assert.match(source, /onClick: \(\) => sendActive\(message\)/)
  assert.match(source, /h\('span', \{ key: 'text' \}, displayLabel\)/)
  assert.match(source, /iconName \? h\(ToolIcon, \{ key: 'icon', name: iconName, size: 12 \}\) : null/)
  // 连接管理按钮与禁用/提示保留
  assert.ok(source.includes("h('span', { key: 'text' }, '转无线')"))
  assert.ok(source.includes("h('span', { key: 'text' }, '配对')"))
  assert.ok(source.includes("h('span', { key: 'text' }, '手填地址')"))
  assert.ok(source.includes("h('span', { key: 'text' }, '断开连接')"))
  assert.ok(source.includes("disabled: (!activeRunning && !serial) || String(activeSession?.serial || serial).includes(':') || Boolean(busy)"))
  assert.ok(source.includes("disabled: Boolean(busy) || !wirelessAddress"))
  assert.ok(source.includes("title: wirelessPlatform === 'ios' ? '停止这台 iPhone 的无线投屏或取消重连，保留配对' : '断开电脑与这台无线设备之间的通道，不影响其他设备'"))
  // 配对/手填地址改为工作区共享字段，视图通过 update 回写，另一端可以即时看到同一输入和结果。
  assert.ok(["pairAddress: ''", "pairConnect: ''", "iosAddress: ''", "pairCode: '', pairNote: '', pairConnect: ''"].some((part) => source.includes(part)))
  assert.match(source, /let state = \{\s*status: null,[\s\S]*?pairAddress: '', pairCode: '', pairNote: '', pairConnect: ''/)
  assert.match(source, /workspace\.update\(\{ pairAddress: value \}\)/)
  assert.match(source, /workspace\.update\(\{ iosAddress: value \}\)/)
  // 分组 DOM 与平台类保留，供按钮流展平与无障碍标签使用
  assert.ok(source.includes("className: `dpm-tools dpm-tools--${activePlatform}`"))
  assert.match(source, /className: 'dpm-nav-bar', role: 'group', 'aria-label': '导航按键'/)
  assert.match(source, /className: 'dpm-tools__row dpm-tools__row--media'/)
  assert.match(source, /className: 'dpm-tools__group dpm-tools__group--volume'/)
  assert.match(source, /className: 'dpm-tools__group dpm-tools__group--view'/)
  assert.match(source, /className: 'dpm-tools__row dpm-tools__group dpm-tools__group--system'/)
  assert.match(source, /className: 'dpm-wire', role: 'group', 'aria-label': '连接管理'/)
  // 新结构：导航/快捷系统/连接管理三块按钮统一包在 dpm-toolbar 流内；配对与手填地址表单在其外、按原顺序独立成块
  assert.match(source, /h\('div', \{ key: 'quickbar', className: 'dpm-quickbar' \}, \[/)
  const quickIndex = source.indexOf("key: 'quickbar', className: 'dpm-quickbar'")
  const workbenchIndex = source.indexOf("key: 'workbench', className: 'dpm-workbench'")
  const stageIndex = source.indexOf("key: 'stage-area', className: 'dpm-stage-area'")
  assert.ok(workbenchIndex > 0 && quickIndex > workbenchIndex && quickIndex < stageIndex, '快捷区必须位于工作台内、舞台之前')
  const toolbarIndex = source.indexOf("key: 'toolbar', className: 'dpm-toolbar'")
  const addressFormIndex = source.indexOf("key: 'ios-address-form'")
  const pairFormIndex = source.indexOf("key: 'pair', className: 'dpm-pair'")
  assert.ok(toolbarIndex > 0, '快捷区内应有 dpm-toolbar 按钮流容器')
  assert.ok(addressFormIndex > toolbarIndex && pairFormIndex > addressFormIndex, '手填地址与配对表单应位于按钮流之后的独立整行块')
  const toolbarBlock = source.slice(toolbarIndex, addressFormIndex)
  assert.ok(toolbarBlock.includes("key: 'nav'") && toolbarBlock.includes("key: 'tools'") && toolbarBlock.includes("key: 'wire'"), '按钮流应同时包含导航、工具系统与连接管理')
  assert.ok(!toolbarBlock.includes('dpm-pair'), '配对/手填地址表单不得被包进按钮流容器')
  // 配对与手填地址表单内部控件保持可用
  for (const fragment of [
    "placeholder: '配对地址：192.168.1.5:37123'", "placeholder: '6 位配对码'",
    "placeholder: '连接地址：192.168.1.5:41234'", 'onClick: pairDevice', 'onClick: closePairing', 'onClick: connectPairAddress',
    "placeholder: 'iPhone 当前的 IP 地址'", "'aria-label': 'iPhone 无线 IP 地址'",
    'onSubmit: (event) => {', 'manualAddress: iosAddress.trim()'
  ]) assert.ok(source.includes(fragment), '配对/手填地址表单缺少原有控件或提交逻辑：' + fragment)
})

test('预设工具栏样式：顶部自适应网格保持原有分组和回调，允许换行而不裁切', () => {
  const css = extractCss()
  // 重排只改变位置与容器，原有动作定义、禁用条件、分组与处理函数均保留。
  assert.match(source, /h\('div', \{ key: 'quickbar', className: 'dpm-quickbar' \}, \[/)
  assert.ok(!source.includes("key: 'dock', className: 'dpm-dock'"), '旧右侧控制坞不再渲染')
  assert.match(css, /\.dpm-quickbar \{[^}]*container-type: inline-size; container-name: dpm-quickbar;/)
  assert.match(css, /\.dpm-quickbar > \.dpm-toolbar \{[^}]*display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(css, /@container dpm-quickbar \(min-width: 250px\) \{ \.dpm-quickbar > \.dpm-toolbar \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); \} \}/)
  assert.match(css, /@container dpm-quickbar \(min-width: 440px\) \{ \.dpm-quickbar > \.dpm-toolbar \{ grid-template-columns: repeat\(6, minmax\(0, 1fr\)\); \} \}/)
  assert.match(css, /@container dpm-quickbar \(min-width: 836px\) \{ \.dpm-quickbar > \.dpm-toolbar \{ grid-template-columns: repeat\(12, minmax\(0, 1fr\)\); \} \}/)
  const overrides = [...css.matchAll(/\.dpm-toolbar \.dpm-btn \{([^}]*)\}/g)]
  const rule = overrides.map((item) => item[1]).find((value) => value.includes('flex: initial'))
  assert.match(rule, /flex: initial; width: 100%; max-width: none; min-width: 0;/)
  assert.match(rule, /height: auto; padding: 4px 3px; gap: 3px; font-size: 11\.5px;/)
  assert.match(rule, /white-space: normal; overflow-wrap: anywhere; text-align: center;/)
  assert.match(css, /\.dpm-nav-bar, \.dpm-tools, \.dpm-tools__row, \.dpm-tools__group, \.dpm-wire \{ display: contents; \}/)
  assert.ok(!css.includes('dpm-dock {'), '旧右列侧坞样式已移除')
  assert.match(css, /\.dpm-pair \{[^}]*display: flex; flex-direction: column; gap: 6px;/)
  assert.match(css, /\.dpm-pair \.dpm-row \{ flex-wrap: wrap; \}/)
  assert.match(source, /className: pairing \? 'dpm-btn dpm-btn--active' : 'dpm-btn'/)
  assert.ok(source.includes("onClick: togglePairing") && source.includes("onClick: dropWireless"))
})

test('共享历史分页：追加、耗尽、失败保留数据、刷新丢弃旧翻页且清除使在途翻页失效', async () => {
  const api = getClientTest()
  const calls = []
  let mode = 'pages'
  let gate = null
  const all = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }]
  const controller = api.createHistoryController({
    pageSize: 2,
    fetchImpl: async (url, init) => {
      calls.push(url)
      if (init?.method === 'DELETE') return jsonResponse(200, { ok: true, cleared: true })
      if (mode === 'fail' && url.includes('offset=2')) return jsonResponse(500, { error: '下一页失败' })
      if (gate) { const current = gate; gate = null; return current.promise }
      const parsed = new URL(url, 'http://local')
      const limit = Number(parsed.searchParams.get('limit')); const offset = Number(parsed.searchParams.get('offset'))
      return jsonResponse(200, { records: all.slice(offset, offset + limit), total: all.length, enabled: true })
    }
  })
  await controller.load()
  assert.equal(calls[0], '/easy-control-phone/api/history?limit=2&offset=0')
  assert.deepEqual(controller.getSnapshot().records.map((record) => record.id), ['a', 'b'])
  assert.equal(controller.getSnapshot().total, 5)
  const firstGate = deferred()
  gate = firstGate
  const more = controller.loadMore()
  gate = null
  assert.equal(controller.getSnapshot().loadingMore, true)
  assert.equal(await controller.loadMore(), false, '在途翻页不可重复发起')
  assert.equal(calls.length, 2)
  firstGate.resolve(jsonResponse(200, { records: all.slice(2, 4), total: 5, enabled: true }))
  assert.equal(await more, true)
  assert.deepEqual(controller.getSnapshot().records.map((record) => record.id), ['a', 'b', 'c', 'd'])
  assert.equal(controller.getSnapshot().loadingMore, false)
  await controller.loadMore()
  assert.equal(calls.at(-1), '/easy-control-phone/api/history?limit=2&offset=4')
  assert.deepEqual(controller.getSnapshot().records.map((record) => record.id), ['a', 'b', 'c', 'd', 'e'])
  assert.equal(await controller.loadMore(), false, '达到 total 后不再请求')
  assert.equal(calls.length, 3)

  // 下一页失败保留已加载的四条与总数，错误可清除后重试。
  await controller.load(); mode = 'fail'; gate = null
  assert.equal(await controller.loadMore(), false)
  assert.equal(controller.getSnapshot().records.length, 2, '刷新回到第一页，失败不追加半页')
  assert.equal(controller.getSnapshot().total, 5)
  assert.equal(controller.getSnapshot().error, '下一页失败')
  assert.equal(controller.getSnapshot().loadingMore, false)
  mode = 'pages'
  assert.equal(await controller.loadMore(), true)
  assert.equal(controller.getSnapshot().records.length, 4)
  assert.equal(controller.getSnapshot().error, '')

  // 旧翻页晚于刷新返回时丢弃；刷新结果不能被旧页拼接污染。
  await controller.load()
  const slowMore = deferred()
  // 下一次 loadMore 直接返回 slowMore，随后的 load 立即返回新快照。
  let interceptMore = true
  const racing = api.createHistoryController({
    pageSize: 2,
    fetchImpl: (url, init) => {
      if (interceptMore && url.includes('offset=2')) { interceptMore = false; return slowMore.promise }
      if (init?.method === 'DELETE') return jsonResponse(200, { ok: true, cleared: true })
      return jsonResponse(200, { records: [{ id: 'fresh-1' }, { id: 'fresh-2' }], total: 4, enabled: true })
    }
  })
  await racing.load()
  const staleMore = racing.loadMore()
  assert.equal(racing.getSnapshot().loadingMore, true)
  await racing.load()
  assert.deepEqual(racing.getSnapshot().records.map((record) => record.id), ['fresh-1', 'fresh-2'])
  assert.equal(racing.getSnapshot().loadingMore, false)
  slowMore.resolve(jsonResponse(200, { records: [{ id: 'stale-a' }, { id: 'stale-b' }], total: 4 }))
  await staleMore
  assert.deepEqual(racing.getSnapshot().records.map((record) => record.id), ['fresh-1', 'fresh-2'], '旧翻页不得追加到刷新结果')

  // 清除成功后旧翻页响应才回来，也不得把记录写回清空状态。
  const clearing = api.createHistoryController({
    pageSize: 2,
    fetchImpl: (url, init) => {
      if (init?.method === 'DELETE') return jsonResponse(200, { ok: true, cleared: true })
      if (url.includes('offset=2')) return slowMore.promise
      return jsonResponse(200, { records: [{ id: 'x' }, { id: 'y' }], total: 3 })
    }
  })
  await clearing.load()
  const oldMore = clearing.loadMore()
  assert.equal(await clearing.clear(), true)
  assert.deepEqual(clearing.getSnapshot(), { records: [], total: 0, enabled: true, loading: false, loadingMore: false, error: '', clearing: false })
  slowMore.resolve(jsonResponse(200, { records: [{ id: 'z' }], total: 3 }))
  await oldMore
  assert.deepEqual(clearing.getSnapshot().records, [])
  assert.equal(await clearing.loadMore(), false)
})

test('共享历史筛选：仅失败与设备、来源、类别、动作、搜索按同一规则组合', () => {
  const { filterHistory } = getClientTest()
  const records = [
    { action: 'tap', ok: true, source: 'manual', category: 'operation', summary: '点击屏幕 (10,20)', device: { deviceId: 'android:A', serial: 'A', displayName: 'Phone A' } },
    { action: 'power', ok: false, source: 'manual', category: 'operation', errorCode: 'E_TIMEOUT', summary: '电源键超时', device: { deviceId: 'android:A', serial: 'A', displayName: 'Phone A' } },
    { action: 'tap', pending: true, source: 'plugin', category: 'connection', summary: '后台运行中', device: { deviceId: 'ios:B', serial: 'B', model: 'Phone B' } }
  ]
  assert.deepEqual(filterHistory(records, { result: 'failed' }).map((record) => record.action), ['power'])
  assert.deepEqual(filterHistory(records, { result: 'failed', query: '电源' }).map((record) => record.action), ['power'])
  assert.deepEqual(filterHistory(records, { result: 'all', source: 'manual' }).length, 2)
  assert.deepEqual(filterHistory(records, { category: 'connection' }).map((record) => record.source), ['plugin'])
  assert.deepEqual(filterHistory(records, { device: 'ios:B', query: '运行中' }).length, 1)
  assert.equal(filterHistory(records, { result: 'failed', device: 'ios:B' }).length, 0, '组合条件取交集')
})

test('夜间可读性契约：共享语义令牌、各交互状态、占位符和禁用态不再使用整控件透明度', () => {
  const css = extractCss()
  const themeStart = css.indexOf('/* === 语义主题与交互状态')
  assert.ok(themeStart > 0)
  const theme = css.slice(themeStart)
  for (const token of ['--dpm-text:', '--dpm-text-2:', '--dpm-text-3:', '--dpm-text-disabled:', '--dpm-surface:', '--dpm-field-bg:', '--dpm-focus:', '--dpm-primary-bg:', '--dpm-ok-text:', '--dpm-warn-text:', '--dpm-danger-text:']) assert.ok(theme.includes(token), '缺少统一语义令牌 ' + token)
  assert.match(theme, /\.dpm-panel, \.ecp-center \{[\s\S]*?color-scheme: light dark;/)
  assert.match(theme, /\.dpm-btn:disabled,[^{]*\{[^}]*opacity: 1;[^}]*color: var\(--dpm-text-disabled\);[^}]*background: var\(--dpm-disabled-bg\);/)
  assert.match(theme, /\.dpm-toolbar \.dpm-btn:hover:not\(:disabled\) \{[^}]*color: var\(--dpm-accent-text\);[^}]*background: var\(--dpm-accent-weak\);/)
  assert.match(theme, /\.dpm-btn--active, \.dpm-btn--active:hover:not\(:disabled\) \{[^}]*color: var\(--dpm-accent-text\);/)
  assert.match(theme, /\.dpm-seg__btn--active,[^{]*\{[^}]*color: var\(--dpm-accent-text\);[^}]*opacity: 1;/)
  assert.match(theme, /\.dpm-field \{[^}]*color: var\(--dpm-text\); background: var\(--dpm-field-bg\); border-color: var\(--dpm-border-strong\);/)
  assert.match(theme, /\.dpm-field::placeholder,[^{]*\{[^}]*color: var\(--dpm-text-2\); opacity: 1;/)
  assert.match(theme, /\.dpm-field:disabled::placeholder \{ color: var\(--dpm-text-disabled\); opacity: 1; \}/)
  assert.match(theme, /\.dpm-field:focus-visible \{[^}]*outline: 2px solid var\(--dpm-focus\);/)
  assert.match(theme, /\.dpm-btn:focus-visible,[^{]*\{[^}]*outline: 2px solid var\(--dpm-focus\);/)
  assert.match(theme, /\.dpm-panel option, \.ecp-center option \{[^}]*color: var\(--dpm-text\); background: var\(--dpm-surface\);/)
  for (const name of ['--dpm-accent-text', '--dpm-violet-text', '--dpm-teal-text', '--dpm-warn-text'])  assert.match(theme, new RegExp('\\.dpm-history__badge[^}]*color: var\\(' + name.replace('--', '--') + '\\)'))
  assert.match(theme, /\.dpm-history__summary \{[^}]*color: var\(--dpm-text-2\); opacity: 1;/)
  assert.match(theme, /\.dpm-caption \{[^}]*color: var\(--dpm-text-2\); opacity: 1;/)
  assert.match(source, /function CenterPanel[^{]*\{[\s\S]*?const historyFeed = usePhoneHistoryFeed\(\{ visible, pollMs: CENTER_REFRESH_MS \}\)/)
  assert.match(source, /function CenterPanel[^{]*\{[\s\S]*?PhoneHistory\(\{/)
  assert.match(source, /showHistory \? h\(PhoneHistoryPanel, \{ key: 'history', visible: Boolean\(visible\) \}\)/)
  assert.match(source, /function PhonePanel[^{]*\{[\s\S]*?showHistory: true, embedded: false/)
  assert.ok(!source.includes('const historyBody = []') && !source.includes('const loadHistory = useCallback'), '旧中心历史实现已删除')
})
