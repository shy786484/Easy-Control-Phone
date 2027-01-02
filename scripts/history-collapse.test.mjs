// 历史折叠偏好：首次折叠、跨入口/窗口共享、旧偏好兼容与拖拽瞬时预览。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const KEY = 'easy-control-phone:history-panel:v1'
const memoryStorage = (initial = {}, options = {}) => {
  const map = new Map(Object.entries(initial))
  return {
    map,
    writes: [],
    getItem(key) { if (options.readThrows) throw new Error('read denied'); return map.has(key) ? map.get(key) : null },
    setItem(key, value) { if (options.writeThrows) throw new Error('quota'); this.writes.push([key, String(value)]); map.set(key, String(value)) },
    removeItem(key) { map.delete(key) }
  }
}
function load(storage) {
  let definition = null
  const listeners = new Map()
  const windowObject = {
    __ModuleLoader__: { load(def) { definition = def } },
    location: { protocol: 'http:', host: '127.0.0.1:58389' },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn) },
    removeEventListener() {}, setTimeout, clearTimeout
  }
  const documentObject = {
    addEventListener() {}, removeEventListener() {}, documentElement: { classList: { add() {}, remove() {} } },
    head: { appendChild() {} }, body: { appendChild() {} }, createElement() { return { style: {}, setAttribute() {}, appendChild() {} } }, querySelector() { return null }
  }
  const sandbox = { window: windowObject, document: documentObject, console, URLSearchParams, URL, setTimeout, clearTimeout, AbortSignal, performance, fetch: async () => ({ ok: false }), navigator: { userAgent: '', platform: 'Win32' } }
  if (storage !== undefined) sandbox.localStorage = storage
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  const ReactStub = new Proxy({ createElement: () => null }, { get: (target, key) => key in target ? target[key] : () => {} })
  const api = definition.factory((name) => { if (name === 'react') return ReactStub; throw new Error('unexpected require: ' + name) }).__test
  return { api, listeners, plain: (value) => JSON.parse(JSON.stringify(value)) }
}
const emit = (env, event) => { for (const fn of env.listeners.get('storage') || []) fn(event) }

test('首次读取默认折叠且不落盘；显式展开与关闭按操作顺序记住', () => {
  const storage = memoryStorage()
  const env = load(storage)
  const { api } = env
  assert.deepEqual(env.plain(api.getHistoryPanelPreference()), { collapsed: true, height: null, ratio: 0.38 })
  assert.equal(storage.writes.length, 0, '仅初始化默认值不得写成用户选择')
  const seen = []
  const unsubscribe = api.subscribeHistoryPanelPreference((state) => seen.push(env.plain(state)))
  api.updateHistoryPanelPreference((base) => ({ collapsed: !base.collapsed }))
  assert.deepEqual(seen.at(-1), { collapsed: false, height: null, ratio: 0.38 })
  assert.equal(storage.map.get(KEY), '{"collapsed":false,"height":null,"ratio":0.38}')
  api.updateHistoryPanelPreference((base) => ({ collapsed: !base.collapsed }))
  assert.deepEqual(seen.at(-1), { collapsed: true, height: null, ratio: 0.38 })
  assert.equal(storage.map.get(KEY), '{"collapsed":true,"height":null,"ratio":0.38}')
  unsubscribe()
  const count = seen.length
  api.updateHistoryPanelPreference({ collapsed: false })
  assert.equal(seen.length, count, '退订后不再收到通知')
})

test('同一模块的中心与侧栏订阅者即时看到一致状态；无 storage 时仅保留会话内共享', () => {
  const env = load()
  const center = []
  const sidebar = []
  env.api.subscribeHistoryPanelPreference((s) => center.push(env.plain(s)))
  env.api.subscribeHistoryPanelPreference((s) => sidebar.push(env.plain(s)))
  env.api.updateHistoryPanelPreference({ collapsed: false })
  assert.equal(center.at(-1).collapsed, false)
  assert.equal(sidebar.at(-1).collapsed, false)
  env.api.updateHistoryPanelPreference((base) => ({ collapsed: !base.collapsed }))
  assert.equal(center.at(-1).collapsed, true)
  assert.equal(sidebar.at(-1).collapsed, true)
})

test('拖拽仅更新瞬时预览不写存储；结束只合并高度比例，不能覆盖其他入口刚折叠的状态', () => {
  const storage = memoryStorage({ [KEY]: '{"collapsed":false,"height":null,"ratio":0.5}' })
  const env = load(storage)
  const { api } = env
  const seen = []
  api.subscribeHistoryPanelPreference((s) => seen.push(env.plain(s)))
  assert.deepEqual(env.plain(api.getHistoryPanelPreference()), { collapsed: false, height: null, ratio: 0.5 })
  const writes = storage.writes.length
  api.updateHistoryPanelPreference({ height: null, ratio: 0.64 }, { persist: false })
  assert.equal(seen.at(-1).ratio, 0.64)
  assert.equal(seen.at(-1).collapsed, false)
  assert.equal(storage.writes.length, writes, '移动中不逐帧写存储')
  assert.equal(storage.map.get(KEY), '{"collapsed":false,"height":null,"ratio":0.5}')
  // 另一实例在拖拽期间折叠；结束手势仅提交高度比例。
  api.updateHistoryPanelPreference(() => ({ collapsed: true }))
  api.updateHistoryPanelPreference({ height: null, ratio: 0.72 })
  assert.deepEqual(env.plain(api.getHistoryPanelPreference()), { collapsed: true, height: null, ratio: 0.72 })
  assert.equal(storage.writes.length, writes + 2)
  assert.equal(JSON.parse(storage.map.get(KEY)).collapsed, true)
  // 取消预览恢复开始的高度比例，仍不写入，也不把折叠改回展开。
  api.updateHistoryPanelPreference({ height: null, ratio: 0.33 }, { persist: false })
  api.updateHistoryPanelPreference({ height: null, ratio: 0.5 }, { persist: false })
  assert.deepEqual(env.plain(api.getHistoryPanelPreference()), { collapsed: true, height: null, ratio: 0.5 })
  assert.equal(storage.writes.length, writes + 2)
  assert.equal(JSON.parse(storage.map.get(KEY)).ratio, 0.72)
})

test('重新打开模块沿用上次显式状态；旧展开偏好和旧自定义高度兼容保留', () => {
  const storage = memoryStorage()
  const first = load(storage)
  first.api.updateHistoryPanelPreference({ collapsed: false, ratio: 0.55 })
  const second = load(storage)
  assert.deepEqual(second.plain(second.api.getHistoryPanelPreference()), { collapsed: false, height: null, ratio: 0.55 }, '刷新后仍展开')
  second.api.updateHistoryPanelPreference((base) => ({ collapsed: !base.collapsed }))
  const third = load(storage)
  assert.equal(third.api.getHistoryPanelPreference().collapsed, true, '关闭面板或重启后保持折叠')
  for (const legacy of [{ collapsed: false, height: 300 }, { collapsed: true, height: 300 }, { collapsed: false, height: 220, ratio: 0.5 }]) {
    const env = load(memoryStorage({ [KEY]: JSON.stringify(legacy) }))
    const state = env.plain(env.api.getHistoryPanelPreference())
    assert.equal(state.collapsed, legacy.collapsed, '显式旧偏好不被升级重置')
    assert.ok(state.ratio >= 0.14 && state.ratio <= 0.82)
  }
  const noFlag = load(memoryStorage({ [KEY]: '{"height":900,"ratio":0.6}' }))
  assert.deepEqual(noFlag.plain(noFlag.api.getHistoryPanelPreference()), { collapsed: true, height: 900, ratio: 0.6 }, '无有效折叠标记按首次默认，同时保留已调大小')
  for (const bad of ['{bad', 'null', '[]', '"expanded"', '{"collapsed":0}', '{"collapsed":"false"}']) {
    const env = load(memoryStorage({ [KEY]: bad }))
    assert.equal(env.api.getHistoryPanelPreference().collapsed, true, '损坏/非法偏好回退折叠: ' + bad)
  }
})

test('同源其他窗口通过 storage 事件同步；删除/清空键回到折叠，其他键与退订后通知不影响状态', () => {
  const storage = memoryStorage()
  const a = load(storage)
  const b = load(storage)
  const seenA = []
  const seenB = []
  a.api.subscribeHistoryPanelPreference((s) => seenA.push(a.plain(s)))
  b.api.subscribeHistoryPanelPreference((s) => seenB.push(b.plain(s)))
  assert.equal(b.listeners.get('storage').length, 1, '同一窗口仅绑定一个 storage 监听')
  a.api.updateHistoryPanelPreference({ collapsed: false, ratio: 0.61 })
  emit(b, { key: KEY, newValue: storage.map.get(KEY) })
  assert.deepEqual(seenB.at(-1), { collapsed: false, height: null, ratio: 0.61 })
  assert.equal(b.api.getHistoryPanelPreference().collapsed, false)
  emit(b, { key: 'unrelated-key', newValue: 'x' })
  assert.equal(seenB.length, 1, '不相关键不触发更新')
  emit(b, { key: KEY, newValue: '{"collapsed":true,"height":null,"ratio":0.61}' })
  assert.equal(seenB.at(-1).collapsed, true)
  emit(b, { key: null, newValue: null })
  assert.equal(seenB.at(-1).collapsed, true, '清空 localStorage 后回到默认折叠')
  a.api.updateHistoryPanelPreference({ collapsed: false })
  emit(b, { key: KEY, newValue: storage.map.get(KEY) })
  assert.equal(seenB.at(-1).collapsed, false)
  emit(b, { key: KEY, newValue: null })
  assert.equal(seenB.at(-1).collapsed, true, '删除偏好键也回到默认折叠')
  assert.equal(seenA.length, 2, 'a 只收到自己两次写入的本地通知，不收到自己写入触发的 storage 事件')
})

test('读取/写入异常不抛出：会话内仍可切换，写失败后新模块无有效偏好则默认折叠', () => {
  const writeFail = load(memoryStorage({}, { writeThrows: true }))
  assert.equal(writeFail.api.getHistoryPanelPreference().collapsed, true)
  assert.doesNotThrow(() => writeFail.api.updateHistoryPanelPreference({ collapsed: false }))
  assert.equal(writeFail.api.getHistoryPanelPreference().collapsed, false, '写入失败仍保留本次会话内的选择')
  const readFail = load(memoryStorage({}, { readThrows: true }))
  assert.equal(readFail.api.getHistoryPanelPreference().collapsed, true)
})

test('折叠是真实收起：中心读取同一偏好，紧凑样式释放超宽历史列并保留展开后的可调轨道', () => {
  const css = source.slice(source.indexOf('/* === 历史折叠偏好'), source.indexOf('function mountStyles'))
  assert.ok(source.includes("'data-history-collapsed': historyCollapsed ? 'true' : undefined"))
  assert.ok(source.includes('const historyPanelPreference = useHistoryPanelPreference()'))
  assert.ok(css.includes('grid-template-columns: minmax(0, var(--center-studio-rail, 16%)) 10px minmax(0, 1fr) clamp(14rem, 7vw, 18rem);'), '折叠时历史列改为随视口伸缩的紧凑宽度')
  assert.ok(css.includes('align-self: start; width: auto; min-width: 0; overflow: visible;') && css.includes('flex: none; width: auto; min-width: 0; align-items: center; padding: 6px 10px;'), '紧凑卡片仅包住标题栏，不占整列高度')
  assert.ok(css.includes('grid-column: 4;'), '历史栏在折叠时移到工作区旁的紧凑列')
  assert.ok(source.includes('!historyCollapsed ?') && source.includes('resetColumn(\'history\') }) : null'), '折叠时不渲染可聚焦的历史分隔条')
  for (const marker of ["!collapsed && clearConfirming ?", "!collapsed ? h('div', { key: 'filters'", "!collapsed && error ?", "!collapsed && (safeRecords.length > 0 || loadingMore) ?"]) assert.ok(source.includes(marker), marker)
  assert.ok(!source.includes('useState(loadHistoryPanelState)'), '组件不再各自保留权威历史偏好副本')
})
