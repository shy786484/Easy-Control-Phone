// 清空操作历史后的跨进程持久化回归：磁盘为唯一真相，旧实例内存不得把已清除记录合并回来。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createHistoryStore, MAX_HISTORY_RECORDS } from '../lib/phone/history.js'

function tempHistory(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return { dir, file: join(dir, 'history.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function runModuleScript(script) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', (code) => code === 0
      ? resolve({ stdout, stderr })
      : reject(new Error('脚本退出码 ' + code + ': ' + stderr + '\n' + stdout)))
  })
}

/** 并发子进程：每个进程前 3 次创建锁目录注入 EPERM；通过拦截 mkdir/rmdir 跟踪本进程是否确实持锁，写入时校验。 */
function injectedConcurrentWorkerScript(moduleUrl, file, worker, perWorker) {
  return [
    "import fs from 'node:fs'",
    "import { syncBuiltinESMExports } from 'node:module'",
    'const file = ' + JSON.stringify(file),
    'const worker = ' + JSON.stringify(worker),
    'const count = ' + JSON.stringify(perWorker),
    "const realMkdir = fs.mkdirSync",
    "const realRmdir = fs.rmdirSync",
    "const realRename = fs.renameSync",
    "let injected = 0",
    "let held = false",
    "const violations = []",
    "fs.mkdirSync = function (path, ...args) {",
    "  const target = String(path)",
    "  if (target === file + '.lock' && injected < 3) {",
    "    injected += 1",
    "    const error = new Error('injected EPERM mkdir lock')",
    "    error.code = 'EPERM'",
    "    throw error",
    "  }",
    "  const result = realMkdir.call(fs, path, ...args)",
    "  if (target === file + '.lock') held = true",
    "  return result",
    "}",
    "fs.rmdirSync = function (path, ...args) {",
    "  const result = realRmdir.call(fs, path, ...args)",
    "  if (String(path) === file + '.lock') held = false",
    "  return result",
    "}",
    "fs.renameSync = function (from, to) {",
    "  if (String(to) === file) {",
    "    if (!held) violations.push('rename-without-held-lock')",
    "    if (!fs.existsSync(file + '.lock')) violations.push('lock-dir-missing')",
    "    else if (!fs.statSync(file + '.lock').isDirectory()) violations.push('lock-not-directory')",
    "  }",
    "  return realRename.call(fs, from, to)",
    "}",
    "syncBuiltinESMExports()",
    "const { createHistoryStore } = await import(" + JSON.stringify(moduleUrl) + ")",
    "const store = createHistoryStore({ filePath: file, persist: true })",
    "const seqs = []",
    "const ids = []",
    "for (let i = 0; i < count; i += 1) {",
    "  const entry = store.record({ action: 'adb', title: 'ADB 命令', source: 'adb', category: 'operation', summary: 'worker ' + worker + ' item ' + i, ok: true, device: { deviceId: 'android:W' + worker, platform: 'android', serial: 'W' + worker } })",
    "  seqs.push(entry.seq)",
    "  ids.push(entry.id)",
    "}",
    "process.stdout.write(JSON.stringify({ worker, injected, violations, seqs, ids }) + '\\n')",
  ].join('\n')
}

/** 单进程：注入锁持续 EPERM、重命名持续 EPERM，校验不无锁写、待落盘保留、恢复补齐、临时文件清理与 clear 失败显式报错。 */
function injectedFailureRecoveryScript(moduleUrl, file, dir) {
  return [
    "import assert from 'node:assert/strict'",
    "import fs from 'node:fs'",
    "import { syncBuiltinESMExports } from 'node:module'",
    'const file = ' + JSON.stringify(file),
    'const dir = ' + JSON.stringify(dir),
    "const realMkdir = fs.mkdirSync",
    "const realRename = fs.renameSync",
    "const realReadFileSync = fs.readFileSync",
    "let lockMode = 'ok'",
    "let readMode = 'ok'",
    "let renameMode = 'ok'",
    "let lockAttempts = 0",
    "let renameAttempts = 0",
    "fs.mkdirSync = function (path, ...args) {",
    "  if (String(path) === file + '.lock') {",
    "    lockAttempts += 1",
    "    if (lockMode === 'eperm') {",
    "      const error = new Error('injected persistent EPERM mkdir lock')",
    "      error.code = 'EPERM'",
    "      throw error",
    "    }",
    "  }",
    "  return realMkdir.call(fs, path, ...args)",
    "}",
    "fs.renameSync = function (from, to) {",
    "  if (String(to) === file) {",
    "    renameAttempts += 1",
    "    if (renameMode === 'fail') {",
    "      const error = new Error('injected persistent EPERM rename')",
    "      error.code = 'EPERM'",
    "      throw error",
    "    }",
    "  }",
    "  return realRename.call(fs, from, to)",
    "}",
    "fs.readFileSync = function (path, ...args) {",
    "  if (readMode === 'eperm' && String(path) === file) {",
    "    const error = new Error('injected persistent EPERM read')",
    "    error.code = 'EPERM'",
    "    throw error",
    "  }",
    "  return realReadFileSync.call(fs, path, ...args)",
    "}",
    "syncBuiltinESMExports()",
    "const { createHistoryStore } = await import(" + JSON.stringify(moduleUrl) + ")",
    "let clock = 100000",
    "const store = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 1), lockWaitMs: 150, renameRetryMs: 60 })",
    "const readDisk = () => JSON.parse(realReadFileSync.call(fs, file, 'utf8')).records",
    "const tmpFiles = () => fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))",
    "const seed = store.record({ action: 'tap', title: '点击', summary: 'seed', ok: true })",
    "assert.equal(seed.seq, 1)",
    "assert.equal(readDisk().length, 1)",
    "lockMode = 'eperm'",
    "const lockAttemptsBefore = lockAttempts",
    "const pendingLock = store.record({ action: 'tap', summary: 'pending-lock', ok: true })",
    "assert.equal(pendingLock.seq, 2)",
    "assert.ok(lockAttempts - lockAttemptsBefore >= 2, '锁错误必须在预算内重试而非首次 break')",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed'], '未持锁时不得写盘')",
    "assert.equal(tmpFiles().length, 0, '未持锁时不得遗留临时文件')",
    "const listedDuringLock = store.list()",
    "assert.deepEqual(listedDuringLock.records.map((item) => item.summary), ['pending-lock', 'seed'])",
    "assert.equal(listedDuringLock.total, 2)",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed'], '读操作也不得无锁写盘')",
    "lockMode = 'ok'",
    "const second = store.record({ action: 'tap', summary: 'after-lock-recover', ok: true })",
    "assert.equal(second.seq, 3)",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover'])",
    "assert.deepEqual(readDisk().map((item) => item.seq), [1, 2, 3])",
    "renameMode = 'fail'",
    "const attemptsBefore = renameAttempts",
    "const pendingRename = store.record({ action: 'tap', summary: 'pending-rename', ok: true })",
    "assert.equal(pendingRename.seq, 4)",
    "assert.ok(renameAttempts - attemptsBefore >= 2, '原子重命名必须在预算内重试')",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover'])",
    "assert.equal(tmpFiles().length, 0, '失败后必须清理临时文件')",
    "const listedDuringRename = store.list()",
    "assert.deepEqual(listedDuringRename.records.map((item) => item.summary), ['pending-rename', 'after-lock-recover', 'pending-lock', 'seed'])",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover'])",
    "renameMode = 'ok'",
    "const finalEntry = store.record({ action: 'tap', summary: 'final', ok: true })",
    "assert.equal(finalEntry.seq, 5)",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover', 'pending-rename', 'final'])",
    "assert.deepEqual(readDisk().map((item) => item.seq), [1, 2, 3, 4, 5])",
    "const reloaded = createHistoryStore({ filePath: file, persist: true })",
    "assert.deepEqual(reloaded.list().records.map((item) => item.summary), ['final', 'pending-rename', 'after-lock-recover', 'pending-lock', 'seed'])",
    "assert.equal(new Set(reloaded.list().records.map((item) => item.id)).size, 5)",
    "readMode = 'eperm'",
    "const pendingRead = store.record({ action: 'tap', summary: 'pending-read', ok: true })",
    "assert.equal(pendingRead.seq, 6)",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover', 'pending-rename', 'final'], '磁盘读取瞬时失败时不得用过期内存快照覆盖磁盘')",
    "assert.equal(tmpFiles().length, 0)",
    "readMode = 'ok'",
    "const afterRead = store.record({ action: 'tap', summary: 'after-read-recover', ok: true })",
    "assert.equal(afterRead.seq, 7)",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover', 'pending-rename', 'final', 'pending-read', 'after-read-recover'])",
    "assert.deepEqual(readDisk().map((item) => item.seq), [1, 2, 3, 4, 5, 6, 7])",
    "renameMode = 'fail'",
    "assert.throws(() => store.clear(), (error) => error.code === 'HISTORY_PERSIST_FAILED')",
    "assert.deepEqual(readDisk().map((item) => item.summary), ['seed', 'pending-lock', 'after-lock-recover', 'pending-rename', 'final', 'pending-read', 'after-read-recover'])",
    "assert.equal(store.list().total, 7)",
    "assert.equal(tmpFiles().length, 0)",
    "renameMode = 'ok'",
    "store.clear()",
    "assert.deepEqual(readDisk(), [])",
    "assert.equal(store.list().total, 0)",
    "assert.equal(store.size, 0)",
    "assert.equal(createHistoryStore({ filePath: file, persist: true }).list().total, 0)",
    "process.stdout.write(JSON.stringify({ ok: true, lockAttempts, renameAttempts, tmpFiles: tmpFiles() }) + '\\n')",
  ].join('\n')
}

test('清除后旧实例不会把已清除记录复活到列表或磁盘', () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-resurrect-')
  try {
    let clock = 1000
    const storeA = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 10) })
    storeA.record({ action: 'tap', title: '旧操作一', summary: 'old-1', ok: true })
    storeA.record({ action: 'swipe', title: '旧操作二', summary: 'old-2', ok: true })
    storeA.record({ action: 'tap', title: '旧操作三', summary: 'old-3', ok: true })
    // storeB 在清除前已加载旧记录到内存，模拟仍在运行的另一个进程/宿主轮询实例。
    const storeB = createHistoryStore({ filePath: file, persist: true })
    assert.equal(storeB.list().total, 3)
    assert.deepEqual(storeB.list().records.map((item) => item.summary), ['old-3', 'old-2', 'old-1'])

    storeA.clear()
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).records, [], '清除后磁盘为空')
    assert.equal(storeA.list().total, 0)
    assert.equal(storeB.list().total, 0, '旧实例读取应看到磁盘的清除结果')
    assert.equal(storeB.size, 0)

    const added = storeB.record({ action: 'tap', title: '新操作', summary: 'new-only', ok: true })
    const disk = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(disk.records.map((item) => item.summary), ['new-only'], '旧实例写入不得合并回旧记录')
    assert.equal(disk.records[0].id, added.id)
    for (const stale of ['old-1', 'old-2', 'old-3']) {
      assert.equal(JSON.stringify(disk).includes(stale), false)
    }

    const fresh = createHistoryStore({ filePath: file, persist: true })
    assert.equal(fresh.list().total, 1)
    assert.equal(fresh.list().records[0].summary, 'new-only')
    assert.equal(fresh.size, 1)
    assert.deepEqual(storeA.list().records.map((item) => item.summary), ['new-only'])
    assert.deepEqual(storeB.list().records.map((item) => item.summary), ['new-only'])
  } finally { cleanup() }
})

test('clear 后新写入的 id 与顺序正常，旧记录不残留', () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-order-')
  try {
    let clock = 10_000
    const store = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 10) })
    const oldA = store.record({ action: 'tap', summary: 'old-a', ok: true })
    const oldB = store.record({ action: 'tap', summary: 'old-b', ok: true })
    store.clear()
    assert.equal(store.size, 0)

    const first = store.record({ action: 'tap', summary: 'fresh-1', ok: true })
    const second = store.record({ action: 'swipe', summary: 'fresh-2', ok: true })
    assert.equal(typeof first.id, 'string')
    assert.ok(first.id.length > 0)
    assert.notEqual(first.id, oldA.id)
    assert.notEqual(first.id, oldB.id)
    assert.notEqual(first.id, second.id)
    assert.ok(first.time > oldB.time)
    assert.ok(second.time > first.time)
    assert.ok(second.seq > first.seq)

    const listed = store.list()
    assert.equal(listed.total, 2)
    assert.deepEqual(listed.records.map((item) => item.summary), ['fresh-2', 'fresh-1'])
    assert.deepEqual(listed.records.map((item) => item.id), [second.id, first.id])
    const upstream = createHistoryStore({ filePath: file, persist: true })
    assert.deepEqual(upstream.list().records.map((item) => item.summary), ['fresh-2', 'fresh-1'])
    assert.equal(JSON.stringify(upstream.list()).includes('old-a'), false)
    assert.equal(JSON.stringify(upstream.list()).includes('old-b'), false)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).records.map((item) => item.id), [first.id, second.id])
  } finally { cleanup() }
})

test('syncFromDisk：首次只建基线，clear 后不把旧记录当新增', () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-sync-')
  try {
    let clock = 20_000
    const writer = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 10) })
    writer.record({ action: 'tap', summary: 'sync-old-1', ok: true })
    writer.record({ action: 'tap', summary: 'sync-old-2', ok: true })

    const host = createHistoryStore({ filePath: file, persist: true })
    assert.equal(host.list().total, 2)
    assert.deepEqual(host.syncFromDisk(), [], '启动后首次同步只建立基线')

    const third = writer.record({ action: 'swipe', summary: 'sync-new-1', ok: true })
    const fresh = host.syncFromDisk()
    assert.equal(fresh.length, 1)
    assert.equal(fresh[0].id, third.id)
    assert.deepEqual(host.syncFromDisk(), [], '同一新增记录不重复上报')

    writer.clear()
    assert.deepEqual(host.syncFromDisk(), [], '清除不产生新增记录')
    assert.equal(host.size, 0)
    assert.equal(host.list().total, 0, '清除后宿主内存中的旧记录不再可见')

    const afterClear = writer.record({ action: 'tap', summary: 'sync-after-clear', ok: true })
    const next = host.syncFromDisk()
    assert.equal(next.length, 1)
    assert.equal(next[0].id, afterClear.id)
    assert.equal(next[0].summary, 'sync-after-clear')
    assert.deepEqual(host.list().records.map((item) => item.summary), ['sync-after-clear'])
    assert.deepEqual(host.syncFromDisk(), [])
  } finally { cleanup() }
})

test('多 store 实例交替写入同一文件：不丢失、不重复、顺序正确', () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-multistore-')
  try {
    let clock = 30_000
    const storeA = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 1) })
    storeA.record({ action: 'tap', summary: 'seed', ok: true })
    const storeB = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 1) })
    for (let i = 0; i < 15; i += 1) {
      storeA.record({ action: 'tap', title: 'A', summary: 'A-' + i, ok: true })
      storeB.record({ action: 'swipe', title: 'B', summary: 'B-' + i, ok: true })
    }
    const fresh = createHistoryStore({ filePath: file, persist: true })
    const records = fresh.list().records
    assert.equal(records.length, 31)
    assert.equal(new Set(records.map((item) => item.id)).size, 31)
    assert.equal(new Set(records.map((item) => item.summary)).size, 31)
    assert.equal(records[0].summary, 'B-14')
    assert.equal(records[1].summary, 'A-14')
    assert.equal(records[records.length - 1].summary, 'seed')
    for (let i = 1; i < records.length; i += 1) assert.ok(records[i].seq < records[i - 1].seq, '列表按最新在前排列')
    const disk = JSON.parse(readFileSync(file, 'utf8')).records
    assert.equal(disk.length, 31)
    for (let i = 1; i < disk.length; i += 1) assert.ok(disk[i].seq > disk[i - 1].seq, '磁盘按写入顺序保留')
  } finally { cleanup() }
})

test('跨进程并发写入：不丢失、不重复、顺序正确并保留最近 500 条', async () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-concurrent-')
  const workers = 4
  const perWorker = 130
  const total = workers * perWorker
  try {
    const moduleUrl = new URL('../lib/phone/history.js', import.meta.url).href
    const script = [
      'import { createHistoryStore } from ' + JSON.stringify(moduleUrl),
      'const file = process.env.EASY_CONTROL_PHONE_HISTORY_TEST_FILE',
      'const worker = process.env.EASY_CONTROL_PHONE_HISTORY_TEST_WORKER',
      'const count = Number(process.env.EASY_CONTROL_PHONE_HISTORY_TEST_COUNT)',
      'const store = createHistoryStore({ filePath: file, persist: true })',
      'for (let i = 0; i < count; i += 1) {',
      '  store.record({ action: "adb", title: "ADB 命令", source: "adb", category: "operation", summary: "worker " + worker + " item " + i, ok: true, device: { deviceId: "android:W" + worker, platform: "android", serial: "W" + worker } })',
      '}',
    ].join('\n')
    await Promise.all(Array.from({ length: workers }, (_, index) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        env: {
          ...process.env,
          EASY_CONTROL_PHONE_HISTORY_TEST_FILE: file,
          EASY_CONTROL_PHONE_HISTORY_TEST_WORKER: String(index),
          EASY_CONTROL_PHONE_HISTORY_TEST_COUNT: String(perWorker),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('error', reject)
      child.on('exit', (code) => code === 0 ? resolve() : reject(new Error('worker ' + index + ' exit ' + code + ': ' + stderr)))
    })))

    const disk = JSON.parse(readFileSync(file, 'utf8')).records
    assert.equal(disk.length, MAX_HISTORY_RECORDS, '磁盘保留 500 条上限')
    const expectedSeqs = Array.from({ length: MAX_HISTORY_RECORDS }, (_, index) => total - MAX_HISTORY_RECORDS + 1 + index)
    assert.deepEqual(disk.map((item) => item.seq), expectedSeqs, '仅保留最近 500 条且顺序连续')
    assert.equal(new Set(disk.map((item) => item.id)).size, MAX_HISTORY_RECORDS)
    assert.equal(new Set(disk.map((item) => item.summary)).size, MAX_HISTORY_RECORDS)

    const store = createHistoryStore({ filePath: file, persist: true })
    const listed = store.list({ limit: MAX_HISTORY_RECORDS })
    assert.equal(listed.total, MAX_HISTORY_RECORDS)
    assert.equal(listed.max, MAX_HISTORY_RECORDS)
    assert.deepEqual(listed.records.map((item) => item.seq), expectedSeqs.slice().reverse())
    assert.equal(new Set(listed.records.map((item) => item.id)).size, MAX_HISTORY_RECORDS)
    for (let i = 1; i < listed.records.length; i += 1) {
      assert.ok(listed.records[i].time <= listed.records[i - 1].time, '列表按时间倒序')
    }
    for (let i = 1; i < disk.length; i += 1) assert.ok(disk[i].time >= disk[i - 1].time, '磁盘按时间顺序')
  } finally { cleanup() }
})

test('in-memory 模式：无 filePath 与 persist:false 的 record/list/clear 正常', () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-memory-')
  try {
    let clock = 40_000
    const noPath = createHistoryStore({ now: () => (clock += 1) })
    const first = noPath.record({ action: 'tap', summary: 'first', ok: true })
    noPath.record({ action: 'swipe', summary: 'second', ok: true })
    assert.equal(noPath.filePath, null)
    assert.equal(noPath.size, 2)
    assert.equal(noPath.max, MAX_HISTORY_RECORDS)
    assert.equal(typeof first.id, 'string')
    assert.deepEqual(noPath.list().records.map((item) => item.summary), ['second', 'first'])
    noPath.clear()
    assert.equal(noPath.size, 0)
    assert.equal(noPath.list().total, 0)
    const again = noPath.record({ action: 'tap', summary: 'again', ok: true })
    assert.equal(noPath.list().total, 1)
    assert.equal(noPath.list().records[0].id, again.id)

    const memory = createHistoryStore({ filePath: file, persist: false, now: () => (clock += 1) })
    assert.equal(memory.filePath, file)
    memory.record({ action: 'tap', summary: 'mem-1', ok: true })
    memory.record({ action: 'tap', summary: 'mem-2', ok: true })
    assert.deepEqual(memory.list().records.map((item) => item.summary), ['mem-2', 'mem-1'])
    assert.equal(existsSync(file), false, 'persist:false 不创建历史文件')
    memory.clear()
    assert.equal(memory.size, 0)
    assert.equal(memory.list().total, 0)
    memory.record({ action: 'tap', summary: 'mem-3', ok: true })
    assert.equal(memory.list().total, 1)
    assert.equal(memory.list().records[0].summary, 'mem-3')
    assert.equal(existsSync(file), false, 'persist:false 的 record/clear 都不写磁盘')
  } finally { cleanup() }
})

test('历史文件损坏或缺失时保留内存记录并可恢复持久化', () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-clear-fallback-')
  try {
    let clock = 50_000
    const store = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 1) })
    store.record({ action: 'tap', summary: 'kept-1', ok: true })
    store.record({ action: 'tap', summary: 'kept-2', ok: true })
    writeFileSync(file, '{not-json', 'utf8')
    assert.deepEqual(store.list().records.map((item) => item.summary), ['kept-2', 'kept-1'])
    assert.equal(store.size, 2)
    const recovered = store.record({ action: 'tap', summary: 'after-corrupt', ok: true })
    const repaired = createHistoryStore({ filePath: file, persist: true })
    assert.deepEqual(repaired.list().records.map((item) => item.summary), ['after-corrupt', 'kept-2', 'kept-1'])
    assert.equal(repaired.list().records[0].id, recovered.id)

    writeFileSync(file, '{}', 'utf8')
    assert.deepEqual(store.list().records.map((item) => item.summary), ['after-corrupt', 'kept-2', 'kept-1'], '缺少 records 数组按损坏处理并保留内存记录')
    assert.equal(store.size, 3)
    store.record({ action: 'tap', summary: 'after-shape', ok: true })
    const repairedShape = createHistoryStore({ filePath: file, persist: true })
    assert.deepEqual(repairedShape.list().records.map((item) => item.summary), ['after-shape', 'after-corrupt', 'kept-2', 'kept-1'])

    rmSync(file, { force: true })
    assert.equal(store.list().total, 4, '文件缺失时仍保留内存记录')
    store.record({ action: 'tap', summary: 'after-delete', ok: true })
    const recreated = createHistoryStore({ filePath: file, persist: true })
    assert.equal(recreated.list().total, 5)
    assert.equal(recreated.list().records[0].summary, 'after-delete')
  } finally { cleanup() }
})

test('跨进程并发写入：mkdir 瞬时 EPERM 安全重试且绝不在未持锁时写盘', async () => {
  const { file, cleanup } = tempHistory('easy-control-phone-history-inject-lock-')
  const workers = 4
  const perWorker = 40
  const total = workers * perWorker
  try {
    const moduleUrl = new URL('../lib/phone/history.js', import.meta.url).href
    const results = await Promise.all(Array.from({ length: workers }, (_, index) =>
      runModuleScript(injectedConcurrentWorkerScript(moduleUrl, file, index, perWorker))))
    const parsed = results.map((result) => JSON.parse(result.stdout.trim().split('\n').pop()))
    for (const item of parsed) {
      assert.equal(item.injected, 3, '每个子进程都注入了 3 次 EPERM')
      assert.deepEqual(item.violations, [], '写入历史文件前必须持有目录锁')
      assert.equal(item.seqs.length, perWorker)
    }
    const allSeqs = parsed.flatMap((item) => item.seqs)
    const allIds = parsed.flatMap((item) => item.ids)
    assert.equal(new Set(allSeqs).size, total, '跨进程返回的 seq 不重复')
    assert.deepEqual(allSeqs.slice().sort((a, b) => a - b), Array.from({ length: total }, (_, index) => index + 1), '返回的 seq 连续无空洞')
    assert.equal(new Set(allIds).size, total, '返回的 id 不重复')
    const disk = JSON.parse(readFileSync(file, 'utf8')).records
    assert.equal(disk.length, total)
    assert.deepEqual(disk.map((item) => item.seq), Array.from({ length: total }, (_, index) => index + 1))
    assert.equal(new Set(disk.map((item) => item.id)).size, total)
    assert.equal(new Set(disk.map((item) => item.summary)).size, total)
    for (let i = 1; i < disk.length; i += 1) assert.ok(disk[i].time >= disk[i - 1].time, '磁盘按时间升序')
    const fresh = createHistoryStore({ filePath: file, persist: true }).list({ limit: MAX_HISTORY_RECORDS })
    assert.equal(fresh.total, total)
    assert.deepEqual(fresh.records.map((item) => item.seq), Array.from({ length: total }, (_, index) => total - index))
  } finally { cleanup() }
})

test('锁等待超时与重命名失败不无锁写、不丢待落盘记录，恢复后补齐且 clear 失败显式报错', async () => {
  const { dir, file, cleanup } = tempHistory('easy-control-phone-history-inject-failure-')
  try {
    const moduleUrl = new URL('../lib/phone/history.js', import.meta.url).href
    const result = await runModuleScript(injectedFailureRecoveryScript(moduleUrl, file, dir))
    const summary = JSON.parse(result.stdout.trim().split('\n').pop())
    assert.equal(summary.ok, true)
    assert.deepEqual(summary.tmpFiles, [], '正常结束后无残留临时文件')
  } finally { cleanup() }
})

test('过期锁目录被隔离清理且不阻塞后续写入', () => {
  const { dir, file, cleanup } = tempHistory('easy-control-phone-history-stale-lock-')
  try {
    const lock = file + '.lock'
    mkdirSync(lock)
    const old = (Date.now() - 60_000) / 1000
    utimesSync(lock, old, old)
    let clock = 70_000
    const store = createHistoryStore({ filePath: file, persist: true, now: () => (clock += 1), lockWaitMs: 1500, lockStaleMs: 30000 })
    const entry = store.record({ action: 'tap', summary: 'after-stale', ok: true })
    assert.equal(entry.seq, 1)
    assert.equal(existsSync(lock), false, '过期锁目录已清理')
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).records.map((item) => item.summary), ['after-stale'])
    assert.deepEqual(readdirSync(dir).filter((name) => name.includes('.stale-')), [], '过期锁隔离目录不残留')
  } finally { cleanup() }
})
