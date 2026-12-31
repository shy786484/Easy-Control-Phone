// 内置 ADB 回归：随包二进制存在且唯一被 provider 使用；平台/架构不支持时给出清晰提示。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { basename, normalize } from 'node:path'
import { BUNDLED_ADB, bundledAdbUnsupportedReason, ensurePlatformTools } from '../lib/adb.js'
import { createAndroidProvider } from '../lib/providers/android/index.js'

test('内置 ADB：三平台随包目录与当前平台二进制', async () => {
  assert.match(BUNDLED_ADB.replace(/\\/g, '/'), /tools\/platform-tools\/(windows\/adb\.exe|macos\/adb|linux\/adb)$/)
  assert.ok(existsSync(BUNDLED_ADB), '当前平台的随包 adb 应存在')
  assert.equal(await ensurePlatformTools(), BUNDLED_ADB)
})

test('内置 ADB：不支持的系统或架构给出清晰中文提示且不再建议 adbPath/PATH', () => {
  const system = bundledAdbUnsupportedReason('freebsd', 'x64')
  assert.match(system, /仅支持 Windows、macOS、Linux/)
  assert.doesNotMatch(system, /adbPath|ADB_PATH|PATH/)
  const arch = bundledAdbUnsupportedReason('linux', 'arm64')
  assert.match(arch, /不受内置 ADB 支持/)
  assert.match(arch, /x64/)
  assert.equal(bundledAdbUnsupportedReason(process.platform, process.arch), '')
})

test('内置 ADB：provider 忽略 adbPath/ADB_PATH/PATH，只运行随包 adb', async () => {
  const previousPath = process.env.PATH
  const previousAdbPath = process.env.ADB_PATH
  process.env.PATH = ''
  process.env.ADB_PATH = 'C:/definitely-not-adb/adb.exe'
  const warnings = []
  try {
    const provider = createAndroidProvider({
      getSettings: () => ({ adbPath: 'C:/definitely-not-adb/adb.exe', mode: 'auto', maxSize: 1280, serverJar: '' }),
      warn: (message) => warnings.push(message)
    })
    let status = await provider.status()
    for (let i = 0; i < 60 && status.preparing; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      status = await provider.status()
    }
    assert.equal(normalize(status.binary), normalize(BUNDLED_ADB), 'binary 必须指向随包内置 adb')
    assert.equal(provider.binary, BUNDLED_ADB)
    assert.equal(status.ok, true, `内置 adb 应可执行：${status.error}`)
    assert.match(status.version, /^Android Debug Bridge/)
    assert.equal(basename(BUNDLED_ADB).startsWith('adb'), true)
    assert.deepEqual(warnings, [])
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath
    if (previousAdbPath === undefined) delete process.env.ADB_PATH; else process.env.ADB_PATH = previousAdbPath
  }
})
test('Android provider 保留 getSettings 闭包（仅用于画质/会话配置，不再用于 adb 选择）', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../lib/providers/android/index.js', import.meta.url), 'utf8')
  assert.match(source, /export function createAndroidProvider\(\{ getSettings, warn(?:, onAdbCommand = null)? \}\)/)
  assert.match(source, /const cfg = getSettings\(\)/)
  assert.doesNotMatch(source, /getSettings\(\)\.adbPath|resolveAdb|hasAdbOnPath/)
})
