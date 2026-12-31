// 操作历史覆盖范围回归：命令解析/脱敏/分类、DSH 工具钩子、插件内置 adb、并发写入与筛选。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { adbAutoOpenEvents, parseAdbInvocations, summarizeAdbArgs, summarizeActionArgs, classifyToolResult, extractToolCommand } from '../lib/phone/adb-command.js'
import { collectAdbCommands, createToolAuditMiddleware, handleAdbCommand } from '../lib/phone/adb-audit.js'
import { createHistoryStore, MAX_HISTORY_RECORDS } from '../lib/phone/history.js'
import { Adb, BUNDLED_ADB } from '../lib/adb.js'

test('解析直接 adb 命令：引号/路径/管道/多条命令/cmd 包装，并正确分类与脱敏', () => {
  const devices = parseAdbInvocations('adb devices -l')
  assert.equal(devices.length, 1)
  assert.equal(devices[0].category, 'readonly')
  assert.equal(devices[0].summary, 'adb devices -l')
  assert.equal(devices[0].serial, '')
  const tap = parseAdbInvocations('adb -s 9429a549 shell input tap 540 1200')[0]
  assert.equal(tap.category, 'operation')
  assert.equal(tap.serial, '9429a549')
  assert.equal(tap.summary, 'adb -s 9429a549 shell input tap 540 1200')
  assert.deepEqual(tap.device, undefined)
  const text = parseAdbInvocations('adb -s S shell input text "hello 世界"')[0]
  assert.equal(text.summary, 'adb -s S shell input text <文本 8 字符>')
  assert.equal(text.summary.includes('hello'), false)
  assert.equal(text.summary.includes('世界'), false)
  const shot = parseAdbInvocations('& "C:\\Android\\platform-tools\\adb.exe" -s S shell screencap -p /sdcard/DCIM/secret-shot.png')[0]
  assert.equal(shot.summary, 'adb -s S shell screencap -p secret-shot.png')
  assert.equal(shot.summary.includes('DCIM'), false)
  const push = parseAdbInvocations('adb -s S push C:\\Users\\me\\private\\a.txt /sdcard/Download/b.txt')[0]
  assert.equal(push.summary, 'adb -s S push a.txt b.txt')
  const install = parseAdbInvocations('adb install -r "C:\\My Secret\\x.apk"')[0]
  assert.equal(install.summary, 'adb install -r x.apk')
  const nested = parseAdbInvocations('cmd /c "adb -s S shell input keyevent 26"')
  assert.equal(nested.length, 1)
  assert.equal(nested[0].summary, 'adb -s S shell input keyevent 26')
  const pw = parseAdbInvocations('pwsh -NoProfile -Command "adb devices"')
  assert.equal(pw.length, 1)
  assert.equal(pw[0].category, 'readonly')
  assert.deepEqual(parseAdbInvocations('Get-Command adb; echo adb devices; node easy-control-phone.mjs tap'), [])
  const chain = parseAdbInvocations('$env:FOO=1; adb connect 192.168.1.5:5555 && adb -s 192.168.1.5:5555 shell settings put global foo secretval')
  assert.equal(chain.length, 2)
  assert.equal(chain[0].category, 'connection')
  assert.equal(chain[0].summary, 'adb connect 192.168.1.5:5555')
  assert.equal(chain[1].category, 'operation')
  assert.equal(chain[1].summary, 'adb -s 192.168.1.5:5555 shell settings put global foo <值 9 字符>')
  const piped = parseAdbInvocations('adb -s S shell cat /sdcard/secret.txt | Out-Null')
  assert.equal(piped.length, 1)
  assert.equal(piped[0].category, 'readonly')
  assert.equal(piped[0].summary, 'adb -s S shell cat secret.txt')
  const reverse = parseAdbInvocations('adb -s S reverse tcp:59001 localabstract:scrcpy_x')[0]
  assert.equal(reverse.category, 'connection')
  const noSerial = parseAdbInvocations('adb reverse tcp:1 localabstract:x')[0]
  assert.equal(noSerial.serial, '')
})

test('插件内部 adb 参数摘要：exec-out/整条 shell/推送/设备发现', () => {
  assert.equal(summarizeAdbArgs(['-s', 'S', 'exec-out', 'screencap', '-p']).summary, 'adb -s S exec-out screencap -p')
  assert.equal(summarizeAdbArgs(['-s', 'S', 'shell', 'screencap -p /sdcard/a.png']).summary, 'adb -s S shell screencap -p a.png')
  assert.equal(summarizeAdbArgs(['devices', '-l']).category, 'readonly')
  assert.equal(summarizeAdbArgs(['-s', 'S', 'push', 'D:\\tmp\\a.txt', '/sdcard/b.txt']).summary, 'adb -s S push a.txt b.txt')
  assert.equal(summarizeAdbArgs(['connect', '192.168.1.9:5555']).category, 'connection')
  assert.equal(summarizeAdbArgs(['-s', 'S', 'shell', 'input', 'text', '秘密abc']).summary.includes('秘密'), false)
})

test('高级动作摘要脱敏：输入文本只记长度，文件路径只留文件名', () => {
  assert.equal(summarizeActionArgs('input-text', { text: '秘密密码abc' }), '输入文本（7 字符）')
  assert.equal(summarizeActionArgs('tap', { x: 100, y: 200 }), '点击 (100, 200)')
  assert.equal(summarizeActionArgs('long-press', { x: 1, y: 2, durationMs: 900 }), '长按 (1, 2) 900ms')
  assert.equal(summarizeActionArgs('swipe', { fromX: 1, fromY: 2, toX: 3, toY: 4, durationMs: 500 }), '滑动 (1, 2) → (3, 4) 500ms')
  assert.equal(summarizeActionArgs('press-key', { key: 'home' }), '按键 home')
  assert.equal(summarizeActionArgs('install-app', { apkPath: 'C:\\secret\\app.apk' }), '安装应用 app.apk')
  assert.equal(summarizeActionArgs('push-file', { localPath: 'C:\\secret\\a.txt', remotePath: '/sdcard/Download/b.txt' }), '推送文件 a.txt → b.txt')
  assert.equal(summarizeActionArgs('pull-file', { remotePath: '/sdcard/DCIM/c.png', outputPath: 'D:\\secret\\c.png' }), '拉取文件 c.png → c.png')
  assert.equal(summarizeActionArgs('input-text', { text: 'x' }).includes('x'), false)
})

test('DSH 工具结果分类：退出码/超时/后台/工具错误/终端退出', () => {
  assert.deepEqual(classifyToolResult('pwsh', { isError: false, value: { kind: 'foreground', exitCode: 0 } }), { ok: true, pending: false })
  assert.deepEqual(classifyToolResult('pwsh', { isError: false, value: { kind: 'foreground', exitCode: 3 } }), { ok: false, pending: false, errorCode: 'EXIT_3' })
  assert.deepEqual(classifyToolResult('bash', { isError: false, value: { timedOut: true } }), { ok: false, pending: false, errorCode: 'TIMEOUT' })
  assert.deepEqual(classifyToolResult('pwsh', { isError: false, value: { kind: 'background', jobId: 'j1' } }), { ok: true, pending: true })
  assert.deepEqual(classifyToolResult('pwsh', { isError: true, error: { code: 'INVALID_ARGS' } }), { ok: false, pending: false, errorCode: 'INVALID_ARGS' })
  assert.deepEqual(classifyToolResult('terminal_send', { isError: false, value: { kind: 'foreground', sessionStatus: { kind: 'exited', exitCode: 2 } } }), { ok: false, pending: false, errorCode: 'EXIT_2' })
  assert.deepEqual(classifyToolResult('terminal_send', { isError: false, value: { kind: 'foreground', waitReason: 'timeout' } }), { ok: true, pending: true })
  assert.equal(extractToolCommand('terminal_send', { text: 'adb devices', submit: false }), null)
  assert.equal(extractToolCommand('terminal_send', { text: 'adb devices' })?.tool, 'terminal_send')
})

test('tools/execute 中间件：只观察不改结果，直接 adb 命令按出现顺序写入且不泄露文本', async () => {
  let clock = 1000
  const store = createHistoryStore({ now: () => clock })
  const middleware = createToolAuditMiddleware({ historyStore: store, now: () => (clock += 1) })
  const resultValue = { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: 'ok', stderr: '' } }
  let nextCalls = 0
  const result = await middleware({ name: 'pwsh', arguments: { command: 'adb -s S shell input text "秘密 abc"; adb devices -l | Out-Null' } }, async () => { nextCalls += 1; return resultValue })
  assert.equal(result, resultValue)
  assert.equal(nextCalls, 1)
  let records = store.list().records
  assert.equal(records.length, 2)
  assert.equal(records[0].summary, 'adb devices -l')
  assert.equal(records[0].category, 'readonly')
  assert.equal(records[0].source, 'adb')
  assert.equal(records[0].ok, true)
  assert.equal(records[1].summary, 'adb -s S shell input text <文本 6 字符>')
  assert.equal(records[1].device.deviceId, 'android:S')
  assert.equal(records[1].category, 'operation')
  assert.equal(records[1].source, 'adb')
  assert.equal(records[1].title, 'ADB 命令')
  assert.equal(JSON.stringify(records).includes('秘密'), false)
  assert.equal(JSON.stringify(records).includes('abc'), false)
  // 非 shell 工具与 PTC 外层程序不解析
  await middleware({ name: 'read', arguments: { file_path: 'adb devices' } }, async () => resultValue)
  await middleware({ name: 'run_code', arguments: { code: 'await tools.pwsh({command: "adb devices"})' } }, async () => resultValue)
  assert.equal(store.list().total, 2)
})

test('tools/execute 中间件：失败、后台与异常都如实记录，bash/终端工具同样生效', async () => {
  let clock = 2000
  const store = createHistoryStore({ now: () => clock })
  const middleware = createToolAuditMiddleware({ historyStore: store, now: () => (clock += 1) })
  await middleware({ name: 'bash', arguments: { command: 'adb -s B install /tmp/x.apk' } }, async () => ({ isError: false, value: { kind: 'foreground', exitCode: 1 } }))
  await middleware({ name: 'pwsh', arguments: { command: 'adb -s P shell input keyevent 26' } }, async () => ({ isError: false, value: { kind: 'background', jobId: 'job-1' } }))
  await middleware({ name: 'terminal_send', arguments: { sessionId: 't1', text: 'adb connect 10.0.0.2:5555' } }, async () => ({ isError: true, error: { code: 'SESSION_NOT_FOUND' } }))
  await assert.rejects(middleware({ name: 'pwsh', arguments: { command: 'adb -s E shell input tap 1 2' } }, async () => { throw Object.assign(new Error('spawn failed'), { code: 'EPERM' }) }), /spawn failed/)
  const records = store.list().records
  assert.equal(records.length, 4)
  assert.equal(records[0].ok, false)
  assert.equal(records[0].errorCode, 'EPERM')
  assert.equal(records[0].summary, 'adb -s E shell input tap 1 2')
  assert.equal(records[1].ok, false)
  assert.equal(records[1].errorCode, 'SESSION_NOT_FOUND')
  assert.equal(records[1].category, 'connection')
  assert.equal(records[2].pending, true)
  assert.equal(records[2].ok, true)
  assert.equal(records[2].device.deviceId, 'android:P')
  assert.equal(records[3].ok, false)
  assert.equal(records[3].errorCode, 'EXIT_1')
  assert.equal(records[3].category, 'operation')
})

test('插件内置 Adb 审计：状态探测不刷屏；操作内命令归并到 commands；独立命令写入历史', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'easy-control-phone-adb-audit-'))
  const file = join(dir, 'history.json')
  try {
    const store = createHistoryStore({ filePath: file, persist: true })
    const adb = new Adb(BUNDLED_ADB, { onCommand: (info) => handleAdbCommand(store, info) })
    await adb.version({ audit: false })
    await adb.devices({ audit: false })
    assert.equal(store.list().total, 0)
    const collected = await collectAdbCommands(async () => {
      await adb.version()
      return 'done'
    })
    assert.equal(collected.value, 'done')
    assert.equal(collected.commands.length, 1)
    assert.equal(collected.commands[0], 'adb version')
    assert.equal(store.list().total, 0, '高级操作内部命令归并，不单独重复记账')
    await adb.devices()
    const records = store.list().records
    assert.equal(records.length, 1)
    assert.equal(records[0].source, 'adb')
    assert.equal(records[0].action, 'adb')
    assert.equal(records[0].category, 'readonly')
    assert.equal(records[0].summary, 'adb devices -l')
    assert.equal(records[0].ok, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('历史新字段与筛选：来源/类别/摘要/命令可检索，旧记录默认插件与操作类别', () => {
  let clock = 5000
  const store = createHistoryStore({ now: () => (clock += 1) })
  const device = { deviceId: 'android:A', platform: 'android', serial: 'A', model: 'Pixel 8' }
  store.record({ action: 'tap', title: '点击', source: 'plugin', category: 'operation', summary: '点击 (100, 200)', commands: ['adb -s A shell input tap 100 200'], device, ok: true })
  store.record({ action: 'adb', title: 'ADB 命令', source: 'adb', category: 'readonly', summary: 'adb -s A shell getprop ro.product.model', device, ok: true })
  store.record({ action: 'press-key', title: '按键', source: 'manual', category: 'operation', summary: '按键 Home (3)', device, ok: true })
  store.record({ action: 'adb-connect', title: 'ADB 无线连接', source: 'plugin', category: 'connection', summary: 'ADB 无线连接 10.0.0.2:5555', ok: false, errorCode: 'ADB_ROUTE_FAILED' })
  store.record({ action: 'tap', title: '点击', ok: true, device })
  assert.equal(store.list({ source: 'adb' }).total, 1)
  assert.equal(store.list({ source: 'manual' }).total, 1)
  assert.equal(store.list({ source: 'plugin' }).total, 3)
  assert.equal(store.list({ category: 'readonly' }).total, 1)
  assert.equal(store.list({ category: 'connection' }).total, 1)
  assert.equal(store.list({ query: 'getprop' }).records[0].source, 'adb')
  assert.equal(store.list({ query: '投屏手动' }).total, 1)
  assert.equal(store.list({ query: '连接管理' }).total, 1)
  assert.equal(store.list({ query: 'input tap 100' }).total, 1)
  const old = store.list().records.find((item) => !item.source)
  assert.ok(old)
  const onlyOld = createHistoryStore({ now: () => 1 })
  const entry = onlyOld.record({ action: 'tap', title: '点击', ok: true })
  assert.equal(entry.source, undefined)
  assert.equal(onlyOld.list({ source: 'plugin' }).total, 1)
})

test('跨进程并发写入：不丢失、不重复、顺序正确且 JSON 完整', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'easy-control-phone-history-concurrency-'))
  const file = join(dir, 'history.json')
  const workers = 4
  const perWorker = 25
  try {
    const moduleUrl = pathToFileURL(join(process.cwd(), 'lib', 'phone', 'history.js')).href
    const script = [
      'import { createHistoryStore } from ' + JSON.stringify(moduleUrl),
      'const [file, worker, count] = process.argv.slice(1)',
      'const store = createHistoryStore({ filePath: file, persist: true })',
      'for (let i = 0; i < Number(count); i += 1) {',
      '  store.record({ action: "adb", title: "ADB 命令", source: "adb", category: "operation", summary: "worker " + worker + " item " + i, ok: true, device: { deviceId: "android:W" + worker, platform: "android", serial: "W" + worker } })',
      '}',
    ].join('\n')
    const children = Array.from({ length: workers }, (_, index) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, '--', file, String(index), String(perWorker)], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('error', reject)
      child.on('exit', (code) => code === 0 ? resolve() : reject(new Error('worker ' + index + ' exit ' + code + ': ' + stderr)))
    }))
    await Promise.all(children)
    const disk = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(disk.records.length, workers * perWorker)
    assert.equal(new Set(disk.records.map((item) => item.id)).size, workers * perWorker)
    assert.equal(new Set(disk.records.map((item) => item.summary)).size, workers * perWorker)
    for (let i = 1; i < disk.records.length; i += 1) assert.ok(disk.records[i].time >= disk.records[i - 1].time, '文件内时间顺序单调')
    const store = createHistoryStore({ filePath: file, persist: true })
    const listed = store.list({ limit: 500 })
    assert.equal(listed.total, workers * perWorker)
    assert.equal(new Set(listed.records.map((item) => item.id)).size, workers * perWorker)
    for (let i = 1; i < listed.records.length; i += 1) assert.ok(listed.records[i].time <= listed.records[i - 1].time, '列表按时间倒序')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('历史上限 500 与重载恢复仍成立', () => {
  const dir = mkdtempSync(join(tmpdir(), 'easy-control-phone-history-cap-'))
  const file = join(dir, 'history.json')
  try {
    const store = createHistoryStore({ filePath: file, persist: true })
    for (let i = 0; i < MAX_HISTORY_RECORDS + 3; i += 1) store.record({ action: 'adb', source: 'adb', summary: 'adb devices -l', ok: true })
    const reloaded = createHistoryStore({ filePath: file, persist: true })
    assert.equal(reloaded.list().total, MAX_HISTORY_RECORDS)
    assert.equal(reloaded.list().records[0].summary, 'adb devices -l')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('自动打开：tools/execute 中带目标设备的直接 adb 操作在执行前广播 operation-start，只读与无目标不触发且按设备去重', async () => {
  let clock = 9000
  const store = createHistoryStore({ now: () => clock })
  const events = []
  const middleware = createToolAuditMiddleware({ historyStore: store, now: () => (clock += 1), onAutoOpen: (event) => events.push(event) })
  const resultValue = { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: '', stderr: '' } }
  let eventsSeenByNext = -1
  const result = await middleware({
    name: 'pwsh',
    arguments: { command: 'adb -s A shell input tap 1 2; adb -s A shell input keyevent 3; adb -s B shell input swipe 1 2 3 4; adb devices -l; adb -s A shell getprop ro.product.model' }
  }, async () => { eventsSeenByNext = events.length; return resultValue })
  assert.equal(result, resultValue)
  assert.equal(eventsSeenByNext, 2, 'next() 执行前已广播两个目标设备')
  assert.equal(events.length, 2, '同一设备多个操作只广播一次，只读查询不广播')
  assert.equal(events[0].type, 'operation-start')
  assert.equal(events[0].action, 'adb')
  assert.equal(events[0].title, 'ADB 命令')
  assert.equal(typeof events[0].time, 'number')
  assert.deepEqual(
    { deviceId: events[0].device.deviceId, platform: events[0].device.platform, serial: events[0].device.serial },
    { deviceId: 'android:A', platform: 'android', serial: 'A' }
  )
  assert.equal(events[1].device.deviceId, 'android:B')
})

test('直接 adb 自动打开边界：只读/全局/无目标/断开类不触发，带 -s 的主动操作与 adb connect 触发', () => {
  const cases = [
    ['adb devices -l', []],
    ['adb version', []],
    ['adb -s A shell getprop ro.product.model', []],
    ['adb -s A shell dumpsys battery', []],
    ['adb -s A logcat -d', []],
    ['adb -s A bugreport', []],
    ['adb shell input tap 1 2', []],
    ['adb install x.apk', []],
    ['adb -s A tcpip 5555', []],
    ['adb -s A reverse tcp:59001 localabstract:scrcpy_x', []],
    ['adb disconnect 192.168.1.9:5555', []],
    ['adb pair 192.168.1.9:37123 123456', []],
    ['adb connect', []],
    ['adb -s A shell input tap 1 2', ['A']],
    ['adb -s A install -r x.apk', ['A']],
    ['adb -s A push a.txt /sdcard/b.txt', ['A']],
    ['adb -s A shell settings put global foo bar', ['A']],
    ['adb -s A exec-out screencap -p', ['A']],
    ['adb connect 192.168.1.9:5555', ['192.168.1.9:5555']]
  ]
  for (const [command, expected] of cases) {
    const invocations = parseAdbInvocations(command)
    assert.equal(invocations.length, 1, command)
    const events = adbAutoOpenEvents(invocations, { time: 42, tool: 'pwsh' })
    assert.deepEqual(events.map((event) => event.device.serial), expected, command)
    for (const event of events) {
      assert.deepEqual(JSON.parse(JSON.stringify({
        type: event.type, action: event.action, title: event.title, time: event.time,
        tool: event.tool, source: event.source, category: event.category, device: event.device
      })), {
        type: 'operation-start', action: 'adb', title: 'ADB 命令', time: 42,
        tool: 'pwsh', source: 'adb', category: event.device.serial.includes(':') && command.startsWith('adb connect') ? 'connection' : 'operation',
        device: { deviceId: 'android:' + event.device.serial, platform: 'android', serial: event.device.serial }
      }, command)
    }
  }
  // 事件摘要沿用脱敏结果，不泄露输入文本与完整路径。
  const secret = adbAutoOpenEvents(parseAdbInvocations('adb -s S shell input text "secret 秘密"'), { time: 1 })
  assert.equal(secret.length, 1)
  assert.equal(JSON.stringify(secret).includes('secret'), false)
  assert.equal(JSON.stringify(secret).includes('秘密'), false)
})

test('直接 adb 自动打开去重：同一命令按目标设备去重并保持出现顺序，多设备各触发一次', () => {
  const invocations = parseAdbInvocations('adb -s A shell input tap 1 2 && adb -s B shell input keyevent 3; adb -s A shell swipe 1 2 3 4; adb devices -l; adb connect 192.168.1.9:5555; adb -s 192.168.1.9:5555 shell input tap 1 2; adb connect 192.168.1.9:5555')
  const events = adbAutoOpenEvents(invocations, { time: 7 })
  assert.deepEqual(events.map((event) => event.device.serial), ['A', 'B', '192.168.1.9:5555'], '重复调用只按设备广播一次并保持出现顺序')
  assert.equal(events.every((event) => event.type === 'operation-start' && event.action === 'adb' && event.title === 'ADB 命令'), true)
})

test('tools/execute 自动打开：next 前广播、回调同步抛错/异步拒绝都不影响执行与结果，失败仍已广播', async () => {
  let clock = 12000
  const store = createHistoryStore({ now: () => clock })
  const resultValue = { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: 'ok', stderr: '' } }
  const delivered = []
  let nextCalls = 0
  const args = { command: 'adb -s A shell input tap 1 2; adb -s B shell input tap 3 4; adb devices -l' }
  const middleware = createToolAuditMiddleware({
    historyStore: store,
    now: () => (clock += 1),
    onAutoOpen: (event) => { delivered.push(event); if (event.device.serial === 'A') throw new Error('sync broadcast failure') }
  })
  const result = await middleware({ name: 'pwsh', arguments: args }, async (...nextArgs) => {
    nextCalls += 1
    assert.equal(nextArgs.length, 0, 'next 调用参数保持不变')
    assert.equal(delivered.length, 2, '两个目标设备都已在执行前派发，单一目标回调异常不影响另一设备')
    return resultValue
  })
  assert.equal(result, resultValue)
  assert.equal(nextCalls, 1)
  assert.deepEqual(args, { command: 'adb -s A shell input tap 1 2; adb -s B shell input tap 3 4; adb devices -l' }, '不修改工具参数')
  assert.deepEqual(delivered.map((event) => event.device.serial), ['A', 'B'])
  const records = store.list().records
  assert.equal(records.length, 3)
  assert.equal(records[0].summary, 'adb devices -l')
  assert.equal(records[1].device.deviceId, 'android:B')
  // 异步广播回调拒绝也不产生 unhandledRejection，且结果不变。
  const asyncMiddleware = createToolAuditMiddleware({
    historyStore: store,
    now: () => (clock += 1),
    onAutoOpen: async () => { throw new Error('async broadcast failure') }
  })
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const asyncResult = await asyncMiddleware({ name: 'bash', arguments: { command: 'adb -s C shell input keyevent 26' } }, async () => resultValue)
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(asyncResult, resultValue)
    assert.deepEqual(unhandled, [])
  } finally { process.off('unhandledRejection', onUnhandled) }
  // 执行抛错：start 已先广播，工具错误原样抛出，失败历史仍记录。
  const thrownEvents = []
  const boom = Object.assign(new Error('device offline'), { code: 'E_DEVICE' })
  const throwing = createToolAuditMiddleware({ historyStore: store, now: () => (clock += 1), onAutoOpen: (event) => thrownEvents.push(event) })
  await assert.rejects(
    throwing({ name: 'terminal_send', arguments: { sessionId: 't1', text: 'adb -s D shell input tap 1 2' } }, async () => { throw boom }),
    (error) => error === boom
  )
  assert.equal(thrownEvents.length, 1)
  assert.equal(thrownEvents[0].device.deviceId, 'android:D')
  assert.equal(thrownEvents[0].tool, 'terminal_send')
  assert.equal(store.list().records[0].action, 'adb')
  assert.equal(store.list().records[0].ok, false)
  assert.equal(store.list().records[0].device.deviceId, 'android:D')
})

test('tools/execute 自动打开：terminal_send 未提交不触发，PTC 外层不解析但内层工具各触发一次', async () => {
  let clock = 13000
  const store = createHistoryStore({ now: () => clock })
  const resultValue = { isError: false, value: { kind: 'foreground', exitCode: 0 } }
  const events = []
  const middleware = createToolAuditMiddleware({ historyStore: store, now: () => (clock += 1), onAutoOpen: (event) => events.push(event) })
  const before = store.list().total
  const noSubmit = await middleware({ name: 'terminal_send', arguments: { sessionId: 't', text: 'adb -s E shell input tap 1 2', submit: false } }, async () => resultValue)
  assert.equal(noSubmit, resultValue)
  assert.equal(events.length, 0)
  assert.equal(store.list().total, before)
  const nested = await middleware({ name: 'run_code', arguments: { code: 'await tools.pwsh({ command: "adb -s P shell input tap 1 2" })' } }, async () => {
    return middleware({ name: 'pwsh', arguments: { command: 'adb -s P shell input tap 1 2' } }, async () => resultValue)
  })
  assert.equal(nested, resultValue)
  assert.equal(events.length, 1)
  assert.equal(events[0].device.deviceId, 'android:P')
  assert.equal(events[0].tool, 'pwsh')
  assert.equal(store.list().total, before + 1)
  const sent = await middleware({ name: 'terminal_send', arguments: { sessionId: 't', text: 'adb -s F shell input keyevent 3' } }, async () => resultValue)
  assert.equal(sent, resultValue)
  assert.equal(events.length, 2)
  assert.equal(events[1].device.deviceId, 'android:F')
  assert.equal(events[1].tool, 'terminal_send')
})
