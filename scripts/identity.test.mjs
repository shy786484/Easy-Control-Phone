// 身份回归：新包名/显示名、入口与补丁一致，并确保工作树不再出现旧品牌标识。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

test('package.json 使用新名称、显示元数据与仓库地址', () => {
  assert.equal(pkg.name, 'easy-control-phone')
  assert.match(pkg.version, /^0\.8\.\d+$/)
  assert.match(pkg.description, /易控/)
  assert.match(pkg.description, /Easy-Control-Phone/)
  assert.equal(pkg.repository.url, 'git+https://github.com/shy786484/Easy-Control-Phone.git')
  assert.equal(pkg.homepage, 'https://github.com/shy786484/Easy-Control-Phone#readme')
  assert.equal(pkg.bugs.url, 'https://github.com/shy786484/Easy-Control-Phone/issues')
  assert.equal(pkg.icon, 'docs/icon.png')
  assert.ok(existsSync(join(root, pkg.icon)))
  assert.deepEqual(pkg.bin, { 'easy-control-phone': 'skills/easy-control-phone/scripts/easy-control-phone.mjs' })
  assert.ok(existsSync(join(root, pkg.bin['easy-control-phone'])))
  assert.ok(pkg.files.includes('locale'))
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(pkg.keywords.includes('easy-control-phone') && pkg.keywords.includes('易控'))
  assert.ok(existsSync(join(root, 'skills', 'easy-control-phone', 'SKILL.md')))
  assert.equal(pkg.engines.dsh, '>=0.2.0-rc.1 <0.5.0-0')
  assert.equal(pkg.dsh.engines.dsh, pkg.engines.dsh)
})

test('本地化显示名：中文「易控」、英文 Easy-Control-Phone', () => {
  const zh = JSON.parse(readFileSync(join(root, 'locale', 'zh.json'), 'utf8'))
  const en = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8'))
  assert.equal(zh.meta.title, '易控')
  assert.equal(en.meta.title, 'Easy-Control-Phone')
  assert.match(zh.meta.description, /易控/)
  assert.match(en.meta.description, /Easy-Control-Phone/)
})

test('cordis.patch.yml、宿主导出、客户端模块与包名一致', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- id: easy-control-phone/)
  assert.match(patch, /name: easy-control-phone/)
  const host = readFileSync(join(root, 'lib', 'index.js'), 'utf8')
  assert.match(host, /export const name = 'easy-control-phone'/)
  assert.match(host, /const BASE = '\/easy-control-phone\/api'/)
  const client = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  assert.match(client, /id: 'easy-control-phone'/)
  assert.match(client, /const BASE = '\/easy-control-phone\/api'/)
  assert.match(client, /const TAB_ID = 'easy-control-phone'/)
  const skill = readFileSync(join(root, 'skills', 'easy-control-phone', 'SKILL.md'), 'utf8')
  assert.match(skill, /^name: easy-control-phone$/m)
})

test('工作树中不存在旧插件名与旧简称（排除上游归属/第三方依赖）', () => {
  const oldShort = ['easy', 'cast'].join('')
  const oldFull = ['dsh', 'adb', oldShort].join('-')
  const skipDirs = new Set(['.git', 'node_modules', '.tmp', 'dist'])
  const skipFiles = new Set(['tools\\scrcpy-server.jar', 'docs\\example.png', 'docs\\icon.png'])
  const hits = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = relative(root, full)
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name) || rel === 'tools\\platform-tools') continue
        walk(full)
      } else {
        if (skipFiles.has(rel)) continue
        if (rel.toLowerCase().includes(oldFull) || rel.toLowerCase().includes(oldShort)) hits.push(rel + ' (path)')
        const buffer = readFileSync(full)
        if (buffer.includes(0)) continue
        const text = buffer.toString('utf8').toLowerCase()
        if (text.includes(oldFull) || text.includes(oldShort)) hits.push(rel + ' (content)')
      }
    }
  }
  walk(root)
  assert.deepEqual(hits, [])
})