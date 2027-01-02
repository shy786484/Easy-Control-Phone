// 高分辨率界面：新增样式只在插件内分级工作，保留旧断点、矢量资源和既有 API。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const marker = '/* === 高分辨率显示：按逻辑容器增宽而非按 DPR 盲目放大；旧断点规则不改写 === */'
const split = source.indexOf(marker)
const base = split >= 0 ? source.slice(0, split) : ''
const end = split >= 0 ? source.indexOf('\n`', split) : -1
const layer = split >= 0 && end > split ? source.slice(split, end) : ''
const block = (from, to) => { const a = layer.indexOf(from); return a < 0 ? '' : layer.slice(a, to ? layer.indexOf(to, a + from.length) : undefined) }
const wide = block('@container ecp-center (min-width: 1680px)', '@container ecp-center (min-width: 2400px)')
const studio = block('@container ecp-center (min-width: 2400px)', '@container ecp-center (min-width: 3200px)')
const max = block('@container ecp-center (min-width: 3200px)', '@media (min-width: 2200px)')
const standalone = (() => { const a = layer.indexOf('@media (min-width: 2200px)'); const b = layer.indexOf('/* === 操作历史 v2'); return a >= 0 && b > a ? layer.slice(a, b) : '' })()

test('高分辨率层位于现有规则之后，原桌面、平板与移动断点保持原样', () => {
  assert.ok(layer.length > 0, '应存在高分辨率样式层')
  assert.equal((layer.match(/\{/g) || []).length, (layer.match(/\}/g) || []).length, '新增 CSS 括号必须成对')
  assert.match(base, /\.ecp-center__inner \{ max-width: 1560px; padding: 16px clamp\(16px, 2\.2vw, 32px\) 24px; gap: 12px; \}/)
  assert.match(base, /@container ecp-center \(min-width: 1120px\)/)
  assert.match(base, /@container ecp-center \(max-width: 1119px\)/)
  assert.match(base, /@container dpm-quickbar \(min-width: 836px\)/)
  assert.match(base, /@container dpm-history \(min-width: 600px\)/)
  assert.ok(source.indexOf(marker) > source.indexOf('@container dpm-history (min-width: 600px)'), '只追加覆盖层，不替换旧断点')
})

test('新宽度与尺度只在中心容器达到高分辨率档位时生效，控件与图标令牌逐渐放大', () => {
  assert.ok(layer.includes('@container ecp-center (min-width: 1680px)'))
  assert.ok(layer.includes('@container ecp-center (min-width: 2400px)'))
  assert.ok(layer.includes('@container ecp-center (min-width: 3200px)'))
  for (const [name, value] of [['--hr-body', '14px'], ['--hr-title', '25px'], ['--hr-logo', '44px'], ['--hr-tool-height', '38px'], ['--hr-icon', '15px'], ['--hr-tool-track', '132px']]) assert.ok(wide.includes(name + ': ' + value), 'Wide ' + name)
  for (const [name, value] of [['--hr-body', '15px'], ['--hr-title', '28px'], ['--hr-logo', '48px'], ['--hr-tool-height', '40px'], ['--hr-icon', '17px']]) assert.ok(studio.includes(name + ': ' + value), 'Studio ' + name)
  for (const [name, value] of [['--hr-body', '16px'], ['--hr-title', '30px'], ['--hr-logo', '50px'], ['--hr-tool-height', '42px'], ['--hr-icon', '18px'], ['--hr-tool-track', '140px']]) assert.ok(max.includes(name + ': ' + value), 'Max ' + name)
  assert.match(wide, /width: 94cqw; max-width: 3040px;/)
  assert.ok(wide.includes('grid-template-columns: clamp(300px, 18cqw, 380px) minmax(0, 1fr)'), 'Wide 档沿用双列但放宽设备与历史列')
  assert.ok(wide.includes('.ecp-center__workspace-head .ecp-center__section-action { margin-right: 0; }'), '高分辨率不再让头部按钮负外边距溢出工作区')
  assert.ok(wide.includes('font-size: var(--hr-title)'))
  assert.ok(wide.includes('min-height: var(--hr-tool-height)'))
  assert.ok(wide.includes('> svg { width: var(--hr-logo-icon); height: var(--hr-logo-icon); }'))
  assert.ok(wide.includes('.dpm-btn svg { width: var(--hr-icon); height: var(--hr-icon); }'))
})

test('超高宽中心仅用 CSS 将既有设备、工作区、历史重排为三列，窄桌面不触发', () => {
  assert.ok(!wide.includes('display: contents'))
  assert.ok(studio.includes('grid-template-columns: var(--hr-devices) minmax(0, 1fr) var(--hr-history)'))
  assert.ok(studio.includes('--hr-devices: clamp(300px, 12cqw, 400px)'))
  assert.ok(studio.includes('--hr-history: clamp(460px, 17cqw, 540px)'))
  assert.ok(studio.includes('.ecp-center__grid { display: contents; }'))
  assert.ok(studio.includes('.ecp-center__grid > .ecp-center__column:not(.ecp-center__history-scope) { grid-column: 1; grid-row: 3;'))
  assert.ok(studio.includes('.ecp-center__history-scope { grid-column: 3; grid-row: 3;'))
  assert.match(base, /\.ecp-center__workspace \{ grid-column: 2; grid-row: 3; height: 100%; min-height: 0; \}/)
  assert.ok(studio.includes('overflow-y: auto'))
  assert.ok(!layer.includes('grid-template-areas'), '不复制或重命名现有节点')
})

test('矢量与细线契约：无位图放大、无缩放滤镜、细线统一整数逻辑像素', () => {
  assert.ok(layer.includes('--dpm-hairline: 1px;'))
  for (const sel of ['.dpm-panel, .dpm-header, .dpm-banner, .dpm-device-card, .dpm-pair, .dpm-settings-row, .dpm-btn, .dpm-field, .dpm-seg, .dpm-history__confirm']) assert.ok(layer.includes(sel))
  assert.ok(layer.includes('border-bottom-width: var(--dpm-hairline);'))
  assert.ok(layer.includes('.dpm-history, .dpm-resize-bar { border-top-width: var(--dpm-hairline); }'))
  const baseLayer = layer.split('/* === 操作历史 v2')[0]
  assert.ok(!/(^|[^-])0\.5px/.test(baseLayer), '基础高分辨率层不再混用半像素轮廓')
  assert.ok(!/zoom\s*:/.test(layer))
  assert.ok(!/transform\s*:/.test(layer))
  assert.ok(!/image-rendering\s*:/.test(layer))
  assert.ok(!/url\(/.test(layer))
  assert.ok(!/@import|font-face/.test(layer))
  assert.ok(source.includes("viewBox: '0 0 16 16'"), '工具栏仍使用 16 格矢量坐标系')
  assert.ok(source.includes("viewBox: '0 0 24 24'"), '中心与入口仍使用 24 格矢量坐标系')
  assert.ok(source.includes('stroke: \'currentColor\''))
})

test('作用域与兼容性：不覆盖宿主全局、不强制独立侧栏换列、无新依赖与行为改动', () => {
  const baseLayer = layer.split('/* === 操作历史 v2')[0]
  assert.ok(!/(^|\n)\s*(:root|html|body|\*)\s*[,{]/.test(layer))
  assert.ok(!layer.includes('!important') || layer.split('/* === 操作历史 v2')[0].indexOf('!important') < 0)
  assert.ok(!/\b(position|display|visibility|pointer-events|z-index)\s*:\s*(fixed|sticky|none|hidden)/.test(baseLayer), '基础高分辨率层不隐藏或脱离文档流控件')
  assert.ok(standalone.includes('.dpm-panel:not(.dpm-panel--embedded)'))
  assert.ok(standalone.includes('min-height: var(--side-control)'))
  assert.ok(standalone.includes('font-size: var(--side-small)'))
  assert.ok(!standalone.includes('grid-template-columns'), '独立侧栏不变列数')
  assert.ok(!/dpm-panel:not\(\.dpm-panel--embedded\)[^{]*\{[^}]*grid-template-columns/.test(source), '侧栏规则不改变列数')
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const dep of ['dependencies', 'devDependencies']) assert.ok(!manifest[dep] || Object.keys(manifest[dep]).length === 0, '不引入依赖: ' + dep)
  assert.deepEqual(Object.keys(manifest.peerDependencies || {}).sort(), ['@deepseek-ai/cordis', '@deepseek-ai/schemastery'], '宿主 peer 依赖保持原清单')
  assert.equal(manifest.version, '0.9.0')
  assert.ok(source.includes('function PhoneRuntimeLayer') && source.includes('function DeviceViewport'))
})
