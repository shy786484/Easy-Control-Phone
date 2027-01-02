// 易控主区域自由布局与统一品牌回归：比例偏好、动态窗口边界、真实分隔条接线、矢量标记。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import vm from 'node:vm'

function loadClient({ localStorage: storage } = {}) {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let definition = null
  const windowObject = { __ModuleLoader__: { load(def) { definition = def } }, location: { protocol: 'http:', host: '127.0.0.1:58389' }, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout }
  const documentObject = { addEventListener() {}, removeEventListener() {}, documentElement: { classList: { add() {}, remove() {} } }, head: { appendChild() {} }, body: { appendChild() {} }, createElement() { return { style: {}, setAttribute() {}, appendChild() {} } }, querySelector() { return null } }
  const sandbox = { window: windowObject, document: documentObject, console, URLSearchParams, URL, setTimeout, clearTimeout, AbortSignal, performance, fetch: async () => ({ ok: false }), navigator: { userAgent: '', platform: 'Win32' } }
  if (storage !== undefined) sandbox.localStorage = storage
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(definition && typeof definition.factory === 'function')
  const ReactStub = new Proxy({ createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.length > 1 ? children : children[0] } }) }, { get: (target, key) => key in target ? target[key] : () => {} })
  const exportsObject = definition.factory((name) => { if (name === 'react') return ReactStub; throw new Error('unexpected require: ' + name) })
  const plain = (value) => value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value
  const testApi = { ...exportsObject.__test, normalizeCenterLayout: (...args) => plain(exportsObject.__test.normalizeCenterLayout(...args)), loadCenterLayout: () => plain(exportsObject.__test.loadCenterLayout()), normalizeWindowSize: (...args) => plain(exportsObject.__test.normalizeWindowSize(...args)), normalizeHistoryPanelState: (...args) => plain(exportsObject.__test.normalizeHistoryPanelState(...args)), loadHistoryPanelState: () => plain(exportsObject.__test.loadHistoryPanelState()) }
  return { testApi, source }
}

test('中心布局偏好：默认、非法值、独立夹取、版本化存储与异常回退', () => {
  const storage = (initial = {}) => { const map = new Map(Object.entries(initial)); return { map, getItem(k) { return map.has(k) ? map.get(k) : null }, setItem(k, v) { map.set(k, String(v)) } } }
  const mem = storage()
  const { testApi: api } = loadClient({ localStorage: mem })
  assert.deepEqual(api.normalizeCenterLayout(null), { rail: 0.23, studioRail: 0.16, history: 0.25 })
  assert.deepEqual(api.normalizeCenterLayout({ rail: 0.3, studioRail: 0.2, history: 0.3 }), { rail: 0.3, studioRail: 0.2, history: 0.3 })
  assert.deepEqual(api.normalizeCenterLayout({ rail: 99, studioRail: -5, history: 0.5 }), { rail: 0.42, studioRail: 0.11, history: 0.38 })
  assert.deepEqual(api.normalizeCenterLayout({ rail: '0.3', studioRail: null, history: Infinity }), { rail: 0.23, studioRail: 0.16, history: 0.25 })
  assert.equal(api.saveCenterLayout({ rail: 0.31, studioRail: 0.22, history: 0.29 }), true)
  assert.deepEqual(JSON.parse(mem.map.get('easy-control-phone:center-layout:v1')), { rail: 0.31, studioRail: 0.22, history: 0.29 })
  assert.deepEqual(api.loadCenterLayout(), { rail: 0.31, studioRail: 0.22, history: 0.29 })
  const corrupt = loadClient({ localStorage: storage({ 'easy-control-phone:center-layout:v1': '{bad' }) }).testApi
  assert.deepEqual(corrupt.loadCenterLayout(), { rail: 0.23, studioRail: 0.16, history: 0.25 })
  const denied = loadClient({ localStorage: { getItem() { throw new Error('denied') }, setItem() { throw new Error('quota') } } }).testApi
  assert.deepEqual(denied.loadCenterLayout(), { rail: 0.23, studioRail: 0.16, history: 0.25 })
  assert.equal(denied.saveCenterLayout({ rail: 0.2 }), false)
  assert.equal(loadClient().testApi.saveCenterLayout({ rail: 0.2 }), false, '无 localStorage 不抛出')
})

test('设备窗口：移除 1600px 硬封顶，按调用时舞台边界夹取且保留比例偏好', () => {
  const { testApi: api } = loadClient()
  assert.equal(api.MAX_WINDOW_WIDTH, Infinity)
  assert.equal(api.MAX_WINDOW_HEIGHT, Infinity)
  assert.deepEqual(api.normalizeWindowSize({ width: 2000, height: 1800 }), { width: 2000, height: 1800 })
  assert.deepEqual(api.normalizeWindowSize({ width: 2500, height: 1800 }, 3000, 1400), { width: 2500, height: 1400 })
  assert.deepEqual(api.normalizeWindowSize({ width: 2600, height: 1900 }, 2100, 1300), { width: 2100, height: 1300 })
  assert.deepEqual(api.normalizeWindowSize({ width: 10, height: 10 }, 3000, 2000), { width: 260, height: 220 })
  assert.deepEqual(api.normalizeWindowSize({ width: 500, height: 600 }, 150, 160), { width: 260, height: 220 }, '极端小容器仍保底可操作尺寸')
  assert.equal(api.normalizeWindowSize(null), null)
})

test('历史相对高度与自然日分组：默认自动、无硬上限、旧默认迁移', () => {
  const { testApi: api } = loadClient()
  assert.deepEqual(api.normalizeHistoryPanelState({ collapsed: false, height: 220 }), { collapsed: false, height: null, ratio: 0.38 })
  assert.deepEqual(api.normalizeHistoryPanelState({ collapsed: true, height: 900, ratio: 0.6 }), { collapsed: true, height: 900, ratio: 0.6 })
  assert.deepEqual(api.normalizeHistoryPanelState({ ratio: 9 }), { collapsed: true, height: null, ratio: 0.82 })
  assert.equal(api.historyHeightBounds(3000).max, 2780)
  assert.equal(api.historyHeightBounds(300).max, 80)
  const now = new Date()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime()
  assert.equal(api.historyDayLabel(now.getTime()), '今天')
  assert.equal(api.historyDayLabel(yesterday), '昨天')
  assert.equal(api.historyDayKey(now.getTime()), api.historyDayKey(now.getTime() + 1))
  assert.equal(api.historyDayKey('not-a-date'), '')
})

test('共享历史 v2：单标题呈现、日期/结果/空态提示与细滚动条样式都属于共享组件', () => {
  const { source } = loadClient()
  const css = source.slice(source.indexOf('/* === 操作历史 v2'))
  for (const cls of ['.dpm-history__day', '.dpm-history__result[data-result="ok"]', '.dpm-history__result[data-result="failed"]', '.dpm-history__summary', '.dpm-history__empty-hint', '.dpm-history__reset', '.dpm-history__list::-webkit-scrollbar-thumb', 'scrollbar-gutter: stable']) assert.ok(css.includes(cls), cls)
  assert.ok(source.includes("'aria-label': '清除筛选条件'"))
  assert.ok(source.includes('还没有操作记录'))
  assert.ok(source.includes('调整或清除筛选条件后再查看。'))
  assert.ok(source.includes("h('div', { key: 'shared-history', className: 'ecp-center__history-shell' }, PhoneHistory("), '中心与侧栏共用 PhoneHistory')
  assert.ok(!source.includes('操作历史摘要'), '旧中心摘要渲染已删除')
  assert.equal((source.match(/function PhoneHistory\(/g) || []).length, 1)
  assert.ok(css.includes('.dpm-stage .dpm-empty-device, .dpm-runtime-layer .dpm-empty-device { color: #d7e1ef; }'), '深色舞台空态在浅色主题仍保持高对比')
})

test('自由调整接线：列/行分隔条、键盘与取消、动态尺寸和无障碍语义', () => {
  const { source } = loadClient()
  assert.match(source, /key: 'rail-divider', className: 'ecp-center__divider ecp-center__divider--rail', role: 'separator'/)
  assert.match(source, /key: 'history-divider', className: 'ecp-center__divider ecp-center__divider--history', role: 'separator'/)
  assert.ok(source.includes("'aria-orientation': 'vertical'"))
  assert.ok(source.includes("onPointerDown: (event) => handleColumnPointerDown('rail', event)"))
  assert.ok(source.includes("onKeyDown: (event) => handleColumnKey('history', event)"))
  assert.ok(source.includes('setPointerCapture?.(pointerId)') && source.includes('lostpointercapture'))
  assert.ok(source.includes("document.body.style.userSelect = 'none'"))
  assert.ok(source.includes('saveCenterLayout(centerLayoutRef.current)'))
  assert.ok(source.includes('writeCenterLayout(initial, false)'), '取消手势恢复起始份额不写存储')
  assert.ok(source.includes('const panel = scoped?.parentElement ?? sectionRef.current?.parentElement'), '历史上限来自父容器实测高度')
  const css = source.slice(source.indexOf('/* === 可调工作区'))
  assert.ok(css.includes('grid-template-columns: minmax(0, var(--center-rail, 23%)) 10px minmax(0, 1fr)'))
  assert.ok(css.includes('grid-template-columns: minmax(0, var(--center-studio-rail, 16%)) 10px minmax(0, 1fr) 10px minmax(0, var(--center-history, 25%))'))
  assert.ok(css.includes('.ecp-center__divider:focus-visible'))
  assert.ok(css.includes('max-width: none'), '内容不再以 1560/3040px 硬封顶')
})
