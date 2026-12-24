'use strict'
const { app } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { updater } = require('./updates.cjs')

const LOCK_FILES = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile', 'LOCK'])

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    try { fs.unlinkSync(tmp) } catch {}
  }
}

function readJsonSafe(file) {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 32768) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function canWriteDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, `.with-write-${crypto.randomUUID()}.tmp`)
    fs.writeFileSync(probe, 'ok')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function copyTreeFiltered(src, dest) {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (LOCK_FILES.has(entry.name)) continue
    const from = path.join(src, entry.name)
    const to = path.join(dest, entry.name)
    try {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        copyTreeFiltered(from, to)
      } else if (entry.isFile()) {
        fs.copyFileSync(from, to)
      }
    } catch (err) {
      // Skip transient Chromium cache files that vanish during shutdown, but never skip SQLite DBs or device keys
      if (/\.(sqlite3|v1|json)$/i.test(entry.name) || entry.name === 'signin.v1') throw err
    }
  }
}

function sameDir(a, b) {
  const na = path.resolve(a).replace(/[\\/]+$/, '')
  const nb = path.resolve(b).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
}

function isSubOrSame(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function initStorageContext(deps = {}) {
  const runtimeApp = deps.app || app
  const argv = deps.argv || process.argv
  const execPath = deps.execPath || process.execPath
  const explicitUserData = argv.some((a) => /^--user-data-dir(?:=|$)/i.test(a))
  if (!runtimeApp.isPackaged || explicitUserData) {
    const currentUserData = runtimeApp.getPath('userData')
    return {
      portable: false,
      installDir: path.dirname(execPath),
      dataRoot: currentUserData,
      defaultDataRoot: currentUserData,
      storeDir: '',
      profileDir: currentUserData,
      custom: false,
      pointerFile: '',
      pendingFile: '',
      errorFile: '',
    }
  }

  const installDir = path.dirname(execPath)
  const defaultDataRoot = path.join(installDir, 'data')
  const pointerFile = path.join(installDir, 'data-location.json')
  const pendingFile = path.join(installDir, 'pending-migration.json')
  const errorFile = path.join(installDir, 'migration-error.json')

  // Execute any queued data/cache migration BEFORE Chromium or SQLite opens a single file lock.
  const pending = readJsonSafe(pendingFile)
  if (pending && typeof pending.from === 'string' && typeof pending.to === 'string') {
    const fromDir = path.resolve(pending.from)
    const toDir = path.resolve(pending.to)
    const createdDest = !fs.existsSync(toDir)
    try {
      if (!path.isAbsolute(fromDir) || !path.isAbsolute(toDir) || sameDir(fromDir, toDir) || isSubOrSame(fromDir, toDir) || isSubOrSame(toDir, fromDir)) {
        throw new Error('迁移路径无效，已保留原有数据目录。')
      }
      if (!canWriteDir(toDir)) throw new Error('目标目录不可写，请检查磁盘权限。')
      if (fs.existsSync(fromDir)) {
        copyTreeFiltered(fromDir, toDir)
        const srcDb = path.join(fromDir, 'store', 'workbench.sqlite3')
        const dstDb = path.join(toDir, 'store', 'workbench.sqlite3')
        if (fs.existsSync(srcDb)) {
          if (!fs.existsSync(dstDb) || fs.statSync(dstDb).size !== fs.statSync(srcDb).size) {
            throw new Error('数据库校验不一致，已取消迁移并完整保留原数据。')
          }
        }
      }
      if (sameDir(toDir, defaultDataRoot)) {
        try { fs.unlinkSync(pointerFile) } catch {}
      } else {
        writeJsonAtomic(pointerFile, { dir: toDir, updatedAt: Date.now() })
      }
      try { fs.unlinkSync(pendingFile) } catch {}
      try { fs.unlinkSync(errorFile) } catch {}
      // Clean old directory after pointer is atomically switched
      if (fs.existsSync(fromDir) && !sameDir(fromDir, toDir)) {
        try { fs.rmSync(fromDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }) } catch {}
      }
    } catch (err) {
      if (createdDest) {
        try { fs.rmSync(toDir, { recursive: true, force: true }) } catch {}
      }
      try { fs.unlinkSync(pendingFile) } catch {}
      try { writeJsonAtomic(errorFile, { message: err?.message || '数据迁移失败，已保留原目录', at: Date.now() }) } catch {}
    }
  }

  let dataRoot = defaultDataRoot
  let custom = false
  const pointer = readJsonSafe(pointerFile)
  if (pointer && typeof pointer.dir === 'string' && path.isAbsolute(pointer.dir)) {
    const candidate = path.resolve(pointer.dir)
    if (canWriteDir(candidate)) {
      dataRoot = candidate
      custom = !sameDir(dataRoot, defaultDataRoot)
    }
  }
  if (!canWriteDir(dataRoot)) {
    // Graceful fallback only if installed inside a read-only system folder (e.g. Program Files without elevation)
    dataRoot = path.join(runtimeApp.getPath('appData'), 'Aieyra with', 'data')
    custom = !sameDir(dataRoot, defaultDataRoot)
    fs.mkdirSync(dataRoot, { recursive: true })
  }

  const profileDir = path.join(dataRoot, 'profile')
  const storeDir = path.join(dataRoot, 'store')
  const crashDir = path.join(dataRoot, 'crashes')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(storeDir, { recursive: true })

  runtimeApp.setPath('userData', profileDir)
  try { runtimeApp.setPath('crashDumps', crashDir) } catch {}

  return {
    portable: true,
    installDir,
    dataRoot,
    defaultDataRoot,
    storeDir,
    profileDir,
    custom,
    pointerFile,
    pendingFile,
    errorFile,
  }
}

function start() {
  const storage = initStorageContext()
  // Acquire the profile lock before inspecting a pending version. A double
  // click in a second process must never count as a failed trial.
  if (!app.requestSingleInstanceLock()) { app.quit(); return }
  const packaged = app.isPackaged
  const target = process.platform + '-' + process.arch
  const base = packaged ? process.resourcesPath : path.resolve(__dirname, '..', 'build', target)
  const binary = path.join(base, 'with-host' + (process.platform === 'win32' ? '.exe' : ''))
  let updates, runtime = { binary, shell: path.join(__dirname, 'shell.cjs') }
  if (packaged && target === 'win32-x64') {
    try {
      const service = updater({ binary, base: app.getVersion(), root: path.join(app.getPath('userData'), 'with-updates-v1') })
      runtime = service.boot()
      updates = service
    } catch (err) { console.error('[updates] init fallback:', err?.message || err) } // Read-only profiles can still use the built-in studio.
  }
  let ready = false, settling, closing = false
  function recover() {
    if (closing || ready || !runtime.id) return false
    closing = true
    try {
      if (!updates.failed()) return false
      app.relaunch()
      app.quit()
      return true
    } catch { return false }
  }
  const timeout = runtime.id ? setTimeout(recover, 45000) : null
  function mounted() {
    if (closing) return
    if (ready) {
      // Confirm an in-window hot-swap trial once the reloaded renderer reports healthy mount
      try { updates?.healthy() } catch {}
      return
    }
    if (settling) return
    settling = setTimeout(() => {
      if (closing) return
      try { updates?.healthy() } catch { recover(); return }
      ready = true
      clearTimeout(timeout)
      updates?.schedule()
    }, 3000)
  }
  app.on('will-quit', () => {
    // A deliberate quick close after the first render is not a crash.
    if (settling && !ready && !closing) { try { updates?.healthy() } catch {} }
    closing = true
    clearTimeout(timeout)
    clearTimeout(settling)
    updates?.stop()
  })
  try {
    require(runtime.shell).launch(runtime.binary, ['--desktop'], { lockedInstance: true, updates, mounted, recover, storage })
  } catch (err) { if (!recover()) throw err }
}
if (app && typeof app.requestSingleInstanceLock === 'function') start()
module.exports = { initStorageContext, copyTreeFiltered, sameDir, isSubOrSame }
