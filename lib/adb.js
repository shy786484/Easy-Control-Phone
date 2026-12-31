// adb 的极薄封装：全部异步、全部带超时。
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { chmod, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = join(here, '..')

/** adb 守护进程的日志目录。 */
function adbTempDir() {
  const dshHome = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
  // 按可写性依次尝试：插件目录、DSH 数据目录、系统临时目录。
  const candidates = [
    join(pluginRoot, '.tmp'),
    join(dshHome, 'tmp', 'easy-control-phone'),
    join(tmpdir(), 'easy-control-phone')
  ]
  for (const candidate of candidates) {
    try {
      mkdirSync(candidate, { recursive: true })
      return candidate
    } catch {}
  }
  return undefined
}

const runFile = promisify(execFile)

/** 插件自带的官方 platform-tools：按平台分目录随 npm 包分发，不读取配置、ADB_PATH 或系统 PATH。 */
const BUNDLED_BINARIES = Object.freeze({
  win32: join(pluginRoot, 'tools', 'platform-tools', 'windows', 'adb.exe'),
  darwin: join(pluginRoot, 'tools', 'platform-tools', 'macos', 'adb'),
  linux: join(pluginRoot, 'tools', 'platform-tools', 'linux', 'adb')
})

/** 各平台官方二进制支持的 CPU 架构；不匹配时给出明确的不支持提示。 */
const SUPPORTED_ARCHES = Object.freeze({
  win32: Object.freeze(['x64']),
  darwin: Object.freeze(['x64', 'arm64']),
  linux: Object.freeze(['x64'])
})

/** 当前平台的内置 adb；平台没有随包二进制时为空字符串。 */
export const BUNDLED_ADB = BUNDLED_BINARIES[process.platform] ?? ''

/** 说明当前平台/架构为何不能使用内置 adb；受支持时返回空字符串。 */
export function bundledAdbUnsupportedReason(platform = process.platform, arch = process.arch) {
  const names = { win32: 'Windows', darwin: 'macOS', linux: 'Linux', freebsd: 'FreeBSD', openbsd: 'OpenBSD', sunos: 'SunOS', aix: 'AIX', android: 'Android' }
  const name = names[platform] ?? platform
  const arches = SUPPORTED_ARCHES[platform]
  if (!arches) return `当前系统 ${name}（${platform}）没有可用的内置 ADB：官方 platform-tools 与插件内置二进制仅支持 Windows、macOS、Linux`
  if (!arches.includes(arch)) return `当前系统 ${name} ${arch} 不受内置 ADB 支持（Windows 需 x64、macOS 需 x64/arm64、Linux 需 x64）`
  return ''
}

/** 校验随包内置的 adb 存在且可执行（不下载、不探测 PATH）；POSIX 上权限位丢失时补 0o755。 */
export async function ensurePlatformTools() {
  const unsupported = bundledAdbUnsupportedReason()
  if (unsupported) throw new Error(unsupported)
  if (!BUNDLED_ADB || !existsSync(BUNDLED_ADB)) {
    throw new Error(`插件内置的 adb 缺失：${BUNDLED_ADB ? relative(pluginRoot, BUNDLED_ADB) : '(未知路径)'}；请重新安装完整的 easy-control-phone 插件包`)
  }
  if (process.platform !== 'win32') {
    try {
      const info = await stat(BUNDLED_ADB)
      if ((info.mode & 0o111) === 0) await chmod(BUNDLED_ADB, 0o755)
    } catch (error) {
      throw new Error(`插件内置的 adb 无法执行：${error.message}`)
    }
  }
  return BUNDLED_ADB
}

export class Adb {
  constructor(binary, { onCommand = null } = {}) {
    this.binary = binary
    this.onCommand = typeof onCommand === 'function' ? onCommand : null
    this.env = { ...process.env }
    this.tempDir = adbTempDir()
    if (this.tempDir) {
      this.env.TEMP = this.tempDir
      this.env.TMP = this.tempDir
      this.env.TMPDIR = this.tempDir
    }
  }

  /** 补建临时目录。 */
  ensureTemp() {
    if (!this.tempDir) return
    try { mkdirSync(this.tempDir, { recursive: true }) } catch {}
  }

  /** 通知审计回调；永不抛出、不改变 adb 返回。 */
  notifyCommand(args, startedAt, result, { audit = true } = {}) {
    if (!audit || !this.onCommand) return
    const finishedAt = Date.now()
    let errorCode
    if (!result.ok) {
      if (result.timedOut) errorCode = 'TIMEOUT'
      else if (typeof result.spawnError === 'string' && result.spawnError) errorCode = result.spawnError.toUpperCase()
      else if (Number.isInteger(result.code) && result.code !== 0) errorCode = `EXIT_${result.code}`
      else errorCode = 'ADB_FAILED'
    }
    try { this.onCommand({ args: [...args], startedAt, finishedAt, ok: result.ok === true, errorCode }) } catch {}
  }

  run(args, { timeout = 20000, encoding = 'utf8', maxBuffer = 16 * 1024 * 1024, audit = true } = {}) {
    this.ensureTemp()
    const startedAt = Date.now()
    const callArgs = [...args]
    return new Promise((resolve) => {
      execFile(this.binary, callArgs, { timeout, windowsHide: true, encoding, maxBuffer, env: this.env }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
        // execFile 超时被杀时 error.code 可能是 null，只有 killed / signal 可辨；保留为附加字段，旧字段语义不变。
        const timedOut = Boolean(error && (error.killed || error.code === 'ETIMEDOUT'))
        const spawnError = error && typeof error.code === 'string' ? error.code : undefined
        // ENOENT 时补一句可读的原因。
        const message = error?.code === 'ENOENT'
          ? '未找到 adb 可执行文件'
          : (stderr ?? (error?.message ?? ''))
        const result = {
          code,
          ok: !error,
          stdout: stdout ?? '',
          stderr: message,
          ...(timedOut ? { timedOut: true } : {}),
          ...(spawnError ? { spawnError } : {})
        }
        this.notifyCommand(callArgs, startedAt, result, { audit })
        resolve(result)
      })
    })
  }

  async version(options = {}) {
    const { ok, stdout, stderr } = await this.run(['version'], options)
    if (!ok) throw new Error(stderr.trim() || 'adb 执行失败')
    return stdout.split('\n')[0].trim()
  }

  /** 解析 `adb devices -l`，返回 [{ serial, state, model }]。 */
  async devices(options = {}) {
    const { ok, stdout, stderr } = await this.run(['devices', '-l'], options)
    if (!ok) throw new Error(`adb devices 失败：${stderr.trim()}`)
    const out = []
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed.length === 0 || trimmed.startsWith('List of devices')) continue
      if (trimmed.startsWith('*')) continue
      const parts = trimmed.split(/\s+/)
      const serial = parts[0]
      const state = parts[1] ?? 'unknown'
      const model = /model:([^\s]+)/.exec(trimmed)?.[1] ?? ''
      if (serial) out.push({ serial, state, model })
    }
    return out
  }

  /** 设备上某个文件的大小；文件不存在或读不到时返回 -1。 */
  async remoteSize(serial, remote) {
    const { ok, stdout } = await this.run(['-s', serial, 'shell', `wc -c < ${remote}`], { timeout: 8000 })
    if (!ok) return -1
    const size = Number.parseInt(stdout.trim(), 10)
    return Number.isFinite(size) ? size : -1
  }

  /**
   * 推送 scrcpy server；设备上已有同尺寸文件时跳过，写入先落临时文件再改名。
   */
  async pushJar(serial, jarPath, remote) {
    const { size } = await stat(jarPath).catch(() => ({ size: 0 }))
    if (size > 0 && (await this.remoteSize(serial, remote)) === size) return
    const staging = `${remote}.part`
    const { ok, stderr, stdout } = await this.run(['-s', serial, 'push', jarPath, staging], { timeout: 60000 })
    if (!ok) {
      // 失败时清理临时文件。
      await this.run(['-s', serial, 'shell', `rm -f ${staging}`], { timeout: 5000 })
      throw new Error(`推送 scrcpy server 失败：${(stderr || stdout).trim()}`)
    }
    const moved = await this.run(['-s', serial, 'shell', `mv -f ${staging} ${remote}`], { timeout: 8000 })
    if (!moved.ok) {
      throw new Error(`准备 scrcpy server 失败：${(moved.stderr || moved.stdout).trim()}`)
    }
  }

  async reverseAdd(serial, local, remote) {
    const { ok, stderr } = await this.run(['-s', serial, 'reverse', local, remote])
    if (!ok) throw new Error(`adb reverse 失败：${stderr.trim()}`)
  }

  async reverseRemove(serial, local) {
    await this.run(['-s', serial, 'reverse', '--remove', local]).catch(() => {})
  }

  /** 列出当前设备的 reverse 转发，返回 [{ local, remote }]。 */
  async reverseList(serial) {
    const { ok, stdout } = await this.run(['-s', serial, 'reverse', '--list'], { timeout: 8000 })
    if (!ok) return []
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      // 每行形如「host-12 localabstract:scrcpy_xxx tcp:59001」，首列是传输标识。
      .map((line) => {
        const parts = line.split(/\s+/)
        return { local: parts[1] ?? '', remote: parts[2] ?? '' }
      })
      .filter((entry) => entry.local.length > 0)
  }

  async shell(serial, command, timeout = 15000) {
    return this.run(['-s', serial, 'shell', command], { timeout })
  }

  /** 二进制模式执行，输出按 Buffer 返回。 */
  execOut(serial, args, timeout = 20000) {
    this.ensureTemp()
    const startedAt = Date.now()
    const callArgs = ['-s', serial, 'exec-out', ...args]
    return new Promise((resolve) => {
      execFile(
        this.binary,
        callArgs,
        { timeout, windowsHide: true, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: this.env },
        (error, stdout, stderr) => {
          const timedOut = Boolean(error && (error.killed || error.code === 'ETIMEDOUT'))
          const spawnError = error && typeof error.code === 'string' ? error.code : undefined
          const result = {
            ok: !error,
            data: stdout ?? Buffer.alloc(0),
            error,
            stderr: stderr ? stderr.toString('utf8') : '',
            ...(timedOut ? { timedOut: true } : {}),
            ...(spawnError ? { spawnError } : {})
          }
          this.notifyCommand(callArgs, startedAt, result)
          resolve(result)
        }
      )
    })
  }

  async screenSize(serial) {
    const { ok, stdout } = await this.shell(serial, 'wm size')
    if (!ok) return null
    // 优先用 Override size（分辨率被改过时以它为准）。
    const override = /Override size:\s*(\d+)x(\d+)/.exec(stdout)
    const physical = /Physical size:\s*(\d+)x(\d+)/.exec(stdout)
    const match = override ?? physical
    if (!match) return null
    return { width: Number(match[1]), height: Number(match[2]) }
  }
}
