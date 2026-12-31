// 客户端历史纯函数回归：来源/类别筛选、摘要脱敏、手动控制与手势描述。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function loadClient({ localStorage: storage } = {}) {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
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
    setTimeout, clearTimeout, AbortSignal, performance, fetch: async () => ({ ok: false }),
    navigator: { userAgent: '', platform: 'Win32' }
  }
  if (storage !== undefined) sandbox.localStorage = storage
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(definition && typeof definition.factory === 'function', 'client 模块应注册到 window.__ModuleLoader__')
  const ReactStub = new Proxy({ createElement: () => null }, { get: (target, key) => key in target ? target[key] : () => {} })
  const exportsObject = definition.factory((name) => { if (name === 'react') return ReactStub; throw new Error('unexpected require: ' + name) })
  assert.ok(exportsObject && exportsObject.__test, '应导出 __test')
  const plain = (value) => value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
  const test = {
    ...exportsObject.__test,
    manualControlSummary: (...args) => plain(exportsObject.__test.manualControlSummary(...args)),
    manualGestureSummary: (...args) => plain(exportsObject.__test.manualGestureSummary(...args)),
    normalizeHistoryPanelState: (...args) => plain(exportsObject.__test.normalizeHistoryPanelState(...args)),
    loadHistoryPanelState: () => plain(exportsObject.__test.loadHistoryPanelState()),
    historyHeightBounds: (...args) => plain(exportsObject.__test.historyHeightBounds(...args))
  }
  return { test, source }
}

const { test: clientTest, source } = loadClient()

test('客户端历史筛选：来源/类别/摘要/命令搜索且旧记录默认插件与操作类别', () => {
  const records = [
    { action: 'tap', title: '点击', source: 'plugin', category: 'operation', summary: '点击 (100, 200)', commands: ['adb -s A shell input tap 100 200'], device: { deviceId: 'android:A', serial: 'A', model: 'Pixel 8' }, ok: true },
    { action: 'adb', title: 'ADB 命令', source: 'adb', category: 'readonly', summary: 'adb -s A shell getprop ro.product.model', ok: true },
    { action: 'press-key', title: '按键', source: 'manual', category: 'operation', summary: '按键 Home (3)', ok: true },
    { action: 'adb-connect', title: 'ADB 无线连接', source: 'plugin', category: 'connection', summary: 'ADB 无线连接 10.0.0.2:5555', ok: false },
    { action: 'tap', title: '点击', ok: true, device: { deviceId: 'android:OLD', serial: 'OLD' } }
  ]
  assert.deepEqual(clientTest.filterHistory(records, { source: 'adb' }).map((r) => r.action), ['adb'])
  assert.deepEqual(clientTest.filterHistory(records, { source: 'manual' }).map((r) => r.action), ['press-key'])
  assert.equal(clientTest.filterHistory(records, { source: 'plugin' }).length, 3)
  assert.deepEqual(clientTest.filterHistory(records, { category: 'readonly' }).map((r) => r.action), ['adb'])
  assert.deepEqual(clientTest.filterHistory(records, { category: 'connection' }).map((r) => r.action), ['adb-connect'])
  assert.equal(clientTest.filterHistory(records, { query: 'getprop' }).length, 1)
  assert.equal(clientTest.filterHistory(records, { query: 'input tap 100' }).length, 1)
  assert.equal(clientTest.filterHistory(records, { query: '投屏手动' }).length, 1)
  assert.equal(clientTest.filterHistory(records, { query: '连接管理' }).length, 1)
  assert.equal(clientTest.filterHistory(records, { query: 'pixel 8', source: 'plugin' }).length, 1)
  assert.equal(clientTest.filterHistory(records, { action: 'adb', query: 'adb' }).length, 1)
})

test('客户端标签与历史摘要：新动作/来源/类别可读，pending 不显示为成功或失败', () => {
  assert.equal(clientTest.actionLabelOf('adb'), 'ADB 命令')
  assert.equal(clientTest.actionLabelOf('rotate-screen'), '旋转屏幕')
  assert.equal(clientTest.actionLabelOf('adb-connect'), 'ADB 无线连接')
  assert.equal(clientTest.sourceLabelOf('plugin'), '插件')
  assert.equal(clientTest.sourceLabelOf('adb'), 'ADB')
  assert.equal(clientTest.sourceLabelOf('manual'), '投屏手动')
  assert.equal(clientTest.categoryLabelOf('readonly'), '只读')
  assert.equal(clientTest.categoryLabelOf('connection'), '连接管理')
  const summary = clientTest.historySummaryOf({ action: 'adb', source: 'adb', category: 'readonly', summary: 'adb devices -l', ok: true })
  assert.match(summary, /ADB.*只读.*ADB 命令.*adb devices -l.*成功/)
  assert.match(clientTest.historySummaryOf({ action: 'adb', source: 'adb', pending: true, ok: true }), /后台运行中/)
  assert.match(clientTest.historySummaryOf({ action: 'tap', source: 'plugin', ok: false, errorCode: 'CONTROL_REJECTED', summary: '点击 (1, 2)' }), /失败.*CONTROL_REJECTED/)
})

test('手动控制摘要：按键/工具栏/滚动/文本脱敏', () => {
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'text', text: '秘密abc' }), { action: 'input-text', title: '输入文本', summary: '输入文本（5 字符）' })
  assert.equal(JSON.stringify(clientTest.manualControlSummary({ kind: 'text', text: '秘密abc' })).includes('秘密'), false)
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'key', keycode: 25 }), { action: 'press-key', title: '按键', summary: '按键 音量- (25)' })
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'key', keycode: 3 }), { action: 'press-key', title: '按键', summary: '按键 Home (3)' })
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'back' }), { action: 'press-key', title: '按键', summary: '按键 返回' })
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'rotate' }), { action: 'rotate-screen', title: '旋转屏幕', summary: '旋转屏幕' })
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'notifications' }), { action: 'notification-panel', title: '通知面板', summary: '打开通知面板' })
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'control-center' }), { action: 'control-center', title: '控制中心', summary: '打开控制中心' })
  assert.equal(clientTest.manualControlSummary({ kind: 'power' }).summary, '按键 电源')
  assert.deepEqual(clientTest.manualControlSummary({ kind: 'scroll', x: 0.5, y: 0.25, dx: 2, dy: -4 }, { width: 1000, height: 2000 }), { action: 'scroll', title: '滚动屏幕', summary: '滚动 (500, 500) Δ(2, -4)' })
  assert.equal(clientTest.manualControlSummary({ kind: 'touch', action: 'down', x: 0.5, y: 0.5 }), null)
  assert.equal(clientTest.manualControlSummary({ kind: 'fullscreen' }), null)
})

test('手动触摸手势聚合：点击/长按/滑动与坐标换算', () => {
  const size = { width: 1000, height: 2000 }
  const start = { startX: 0.5, startY: 0.5 }
  assert.deepEqual(clientTest.manualGestureSummary(start, { x: 0.5, y: 0.5 }, { durationMs: 80, maxDistancePx: 2, size }), { action: 'tap', title: '点击', summary: '点击 (500, 1000)' })
  assert.deepEqual(clientTest.manualGestureSummary(start, { x: 0.5, y: 0.5 }, { durationMs: 650, maxDistancePx: 3, size }), { action: 'long-press', title: '长按', summary: '长按 (500, 1000) 650ms' })
  assert.deepEqual(clientTest.manualGestureSummary({ startX: 0.1, startY: 0.2 }, { x: 0.5, y: 0.6 }, { durationMs: 120, maxDistancePx: 100, size }), { action: 'swipe', title: '滑动', summary: '滑动 (100, 400) → (500, 1200) 120ms' })
  assert.equal(clientTest.manualGestureSummary(null, { x: 0, y: 0 }, { size }), null)
})

test('客户端声明：上报手动历史、来源/类别筛选控件与文本合并入口存在', () => {
  assert.match(source, /\/history\/manual/)
  assert.match(source, /按来源筛选/)
  assert.match(source, /按操作类别筛选/)
  assert.match(source, /搜索动作、设备、命令摘要或错误码/)
  assert.match(source, /finishManualGesture\(/)
  assert.match(source, /queueManualText\(/)
  assert.match(source, /keepalive: true/)
})

test('历史面板纯函数：高度夹紧、面板上限、拖拽方向、键盘步进与非法状态回退', () => {
  assert.equal(clientTest.HISTORY_PANEL_KEY, 'easy-control-phone:history-panel:v1')
  assert.equal(clientTest.HISTORY_HEIGHT_MIN, 72)
  assert.equal(clientTest.HISTORY_HEIGHT_MAX, 520)
  assert.equal(clientTest.HISTORY_HEIGHT_DEFAULT, 220)

  // clampHistoryHeight：数字夹紧到 [最小, min(520, 上限)]，非数字回退默认高度（默认高度同样受上限约束）
  assert.equal(clientTest.clampHistoryHeight(undefined), 220)
  assert.equal(clientTest.clampHistoryHeight(0), 72)
  assert.equal(clientTest.clampHistoryHeight(-50), 72)
  assert.equal(clientTest.clampHistoryHeight(71.6), 72)
  assert.equal(clientTest.clampHistoryHeight(220.4), 220)
  assert.equal(clientTest.clampHistoryHeight(220.6), 221)
  assert.equal(clientTest.clampHistoryHeight(9999), 520)
  assert.equal(clientTest.clampHistoryHeight(Number.NaN), 220)
  assert.equal(clientTest.clampHistoryHeight('300'), 220, '非 number 值视作非法并回退默认高度')
  assert.equal(clientTest.clampHistoryHeight(190, 150), 150, '面板可用上限低于当前高度时取上限')
  assert.equal(clientTest.clampHistoryHeight(undefined, 100), 100, '默认高度受面板上限约束')
  assert.equal(clientTest.clampHistoryHeight(400, 10), 72, '上限不低于最小高度')
  assert.equal(clientTest.clampHistoryHeight(400, 9999), 400, '合法高度不因上限更大被放大')
  assert.equal(clientTest.clampHistoryHeight(9999, 9999), 520, '上限不超过硬上限')

  // historyHeightBounds：面板越矮最大高度越小，但永不低于最小高度；0/非法值回退满上限
  assert.deepEqual(clientTest.historyHeightBounds(0), { min: 72, max: 520 })
  assert.deepEqual(clientTest.historyHeightBounds(Number.NaN), { min: 72, max: 520 })
  assert.deepEqual(clientTest.historyHeightBounds(1000), { min: 72, max: 520 })
  assert.deepEqual(clientTest.historyHeightBounds(740), { min: 72, max: 520 })
  assert.deepEqual(clientTest.historyHeightBounds(700), { min: 72, max: 480 })
  assert.deepEqual(clientTest.historyHeightBounds(520), { min: 72, max: 300 })
  assert.deepEqual(clientTest.historyHeightBounds(300), { min: 72, max: 80 })
  assert.deepEqual(clientTest.historyHeightBounds(200), { min: 72, max: 72 })

  // resizeHistoryHeight：向上拖（clientY 变小）变大，向下拖变小，实时夹紧且非法坐标保持基准
  assert.equal(clientTest.resizeHistoryHeight(200, 300, 250), 250)
  assert.equal(clientTest.resizeHistoryHeight(200, 300, 350), 150)
  assert.equal(clientTest.resizeHistoryHeight(200, 300, 100, 240), 240)
  assert.equal(clientTest.resizeHistoryHeight(200, 300, 900), 72)
  assert.equal(clientTest.resizeHistoryHeight(480, 300, 0, 500), 500)
  assert.equal(clientTest.resizeHistoryHeight(200, Number.NaN, 350), 200)
  assert.equal(clientTest.resizeHistoryHeight(200, 300, Number.NaN), 200)

  // stepHistoryHeight：上下方向键、翻页与 Home/End
  assert.equal(clientTest.stepHistoryHeight(200, 'ArrowUp'), 216)
  assert.equal(clientTest.stepHistoryHeight(200, 'ArrowDown'), 184)
  assert.equal(clientTest.stepHistoryHeight(512, 'ArrowUp'), 520)
  assert.equal(clientTest.stepHistoryHeight(80, 'ArrowDown'), 72)
  assert.equal(clientTest.stepHistoryHeight(200, 'PageUp'), 264)
  assert.equal(clientTest.stepHistoryHeight(200, 'PageDown'), 136)
  assert.equal(clientTest.stepHistoryHeight(200, 'Home'), 72)
  assert.equal(clientTest.stepHistoryHeight(200, 'End'), 520)
  assert.equal(clientTest.stepHistoryHeight(200, 'End', 300), 300)
  assert.equal(clientTest.stepHistoryHeight(420, 'ArrowUp', 430), 430)
  assert.equal(clientTest.stepHistoryHeight(200, 'Enter'), 200)
  assert.equal(clientTest.stepHistoryHeight(9999, 'ArrowUp'), 520)

  // normalizeHistoryPanelState：仅接受布尔 collapsed 与有限数字 height，旧/非法值回退
  assert.deepEqual(clientTest.normalizeHistoryPanelState(null), { collapsed: false, height: 220 })
  assert.deepEqual(clientTest.normalizeHistoryPanelState([]), { collapsed: false, height: 220 })
  assert.deepEqual(clientTest.normalizeHistoryPanelState({ collapsed: true, height: 300 }), { collapsed: true, height: 300 })
  assert.deepEqual(clientTest.normalizeHistoryPanelState({ collapsed: 'true', height: '300' }), { collapsed: false, height: 220 })
  assert.deepEqual(clientTest.normalizeHistoryPanelState({ collapsed: 1, height: 0 }), { collapsed: false, height: 72 })
  assert.deepEqual(clientTest.normalizeHistoryPanelState({ height: 99999 }), { collapsed: false, height: 520 })
  assert.deepEqual(clientTest.normalizeHistoryPanelState({ height: -20 }), { collapsed: false, height: 72 })
  assert.notEqual(clientTest.HISTORY_PANEL_KEY, 'easy-control-phone:window-sizes:v1', '历史面板与窗口尺寸使用独立存储 key')
})

test('历史面板偏好持久化：独立 key 往返保存、旧/非法存储回退、读写异常不抛出', () => {
  const createStorage = (initial = {}) => {
    const map = new Map(Object.entries(initial))
    return {
      map,
      reads: [],
      writes: [],
      getItem(key) { this.reads.push(key); return map.has(key) ? map.get(key) : null },
      setItem(key, value) { this.writes.push(key); map.set(key, String(value)) },
      removeItem(key) { map.delete(key) }
    }
  }

  // 首次访问与保存/读取往返
  const storage = createStorage()
  const first = loadClient({ localStorage: storage }).test
  assert.deepEqual(first.loadHistoryPanelState(), { collapsed: false, height: 220 })
  assert.equal(first.saveHistoryPanelState({ collapsed: true, height: 300 }), true)
  assert.deepEqual(storage.reads, ['easy-control-phone:history-panel:v1'])
  assert.deepEqual(storage.writes, ['easy-control-phone:history-panel:v1'])
  assert.equal(storage.map.get('easy-control-phone:history-panel:v1'), '{"collapsed":true,"height":300}')
  assert.deepEqual(first.loadHistoryPanelState(), { collapsed: true, height: 300 })
  assert.equal(storage.map.size, 1, '只写独立的历史面板 key')

  // 保存时把越界值规范化后落盘
  assert.equal(first.saveHistoryPanelState({ collapsed: false, height: 99999 }), true)
  assert.deepEqual(first.loadHistoryPanelState(), { collapsed: false, height: 520 })

  // 旧版/损坏/类型不符的存储值全部回退默认值
  for (const bad of ['{bad json', 'null', '[]', '123', '"text"', '{"collapsed":"yes","height":"big"}']) {
    const broken = loadClient({ localStorage: createStorage({ [first.HISTORY_PANEL_KEY]: bad }) }).test
    assert.deepEqual(broken.loadHistoryPanelState(), { collapsed: false, height: 220 }, '非法存储应回退默认：' + bad)
  }

  // getItem 抛错（隐私模式/配额）时读取回退，不抛出
  const throwingRead = loadClient({ localStorage: { getItem() { throw new Error('denied') }, setItem() {} } }).test
  assert.deepEqual(throwingRead.loadHistoryPanelState(), { collapsed: false, height: 220 })

  // setItem 抛错时保存返回 false，不抛出
  const failingWrite = loadClient({ localStorage: {
    getItem() { return null },
    setItem() { throw new Error('QuotaExceeded') }
  } }).test
  assert.equal(failingWrite.saveHistoryPanelState({ collapsed: true, height: 260 }), false)

  // 没有 localStorage 的运行环境：读取默认、保存返回 false
  const noStorage = loadClient().test
  assert.deepEqual(noStorage.loadHistoryPanelState(), { collapsed: false, height: 220 })
  assert.equal(noStorage.saveHistoryPanelState({ collapsed: true, height: 260 }), false)
})
