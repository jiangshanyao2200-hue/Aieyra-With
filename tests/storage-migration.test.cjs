'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { initStorageContext } = require('../app/main.cjs')

function makeMockApp(opts = {}) {
  const paths = new Map([
    ['userData', opts.userData || path.join(opts.root, 'default-userdata')],
    ['appData', opts.appData || path.join(opts.root, 'roaming-appdata')],
  ])
  return {
    isPackaged: opts.isPackaged ?? true,
    getPath(name) {
      return paths.get(name) || ''
    },
    setPath(name, value) {
      paths.set(name, value)
    },
    _paths: paths,
  }
}

test('packaged launch defaults all data and cache beside install directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'with-portable-'))
  try {
    const installDir = path.join(root, 'MyApps', 'Aieyra with')
    fs.mkdirSync(installDir, { recursive: true })
    const mockApp = makeMockApp({ root, isPackaged: true })
    const ctx = initStorageContext({
      app: mockApp,
      execPath: path.join(installDir, 'Aieyra with.exe'),
      argv: ['Aieyra with.exe'],
    })
    const expectedData = path.join(installDir, 'data')
    assert.equal(ctx.portable, true)
    assert.equal(ctx.custom, false)
    assert.equal(ctx.dataRoot, expectedData)
    assert.equal(ctx.storeDir, path.join(expectedData, 'store'))
    assert.equal(ctx.profileDir, path.join(expectedData, 'profile'))
    assert.equal(mockApp.getPath('userData'), path.join(expectedData, 'profile'))
    assert.equal(mockApp.getPath('crashDumps'), path.join(expectedData, 'crashes'))
    assert.equal(fs.existsSync(ctx.storeDir), true)
    assert.equal(fs.existsSync(ctx.profileDir), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('explicit --user-data-dir overrides portable co-located directory for test harness', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'with-override-'))
  try {
    const installDir = path.join(root, 'Install')
    const overrideDir = path.join(root, 'TestProfile')
    fs.mkdirSync(installDir, { recursive: true })
    const mockApp = makeMockApp({ root, isPackaged: true, userData: overrideDir })
    const ctx = initStorageContext({
      app: mockApp,
      execPath: path.join(installDir, 'Aieyra with.exe'),
      argv: ['Aieyra with.exe', `--user-data-dir=${overrideDir}`],
    })
    assert.equal(ctx.portable, false)
    assert.equal(ctx.dataRoot, overrideDir)
    assert.equal(ctx.storeDir, '')
    assert.equal(mockApp.getPath('userData'), overrideDir)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('boot-time migration moves SQLite + cache cleanly, skips lockfiles, persists pointer, and resets back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'with-migrate-'))
  try {
    const installDir = path.join(root, 'App')
    const defaultData = path.join(installDir, 'data')
    const migratedData = path.join(root, 'D_Drive_Data', 'Aieyra with data')
    fs.mkdirSync(path.join(defaultData, 'store'), { recursive: true })
    fs.mkdirSync(path.join(defaultData, 'profile', 'Cache'), { recursive: true })
    const dbContent = Buffer.from('SQLite format 3\0test-db-payload-1234567890')
    fs.writeFileSync(path.join(defaultData, 'store', 'workbench.sqlite3'), dbContent)
    fs.writeFileSync(path.join(defaultData, 'profile', 'Cache', 'blob.bin'), 'cached-image')
    fs.writeFileSync(path.join(defaultData, 'profile', 'SingletonLock'), 'stale-lock')
    fs.writeFileSync(
      path.join(installDir, 'pending-migration.json'),
      JSON.stringify({ from: defaultData, to: migratedData }),
      'utf8'
    )

    // 1. Boot executes migration to custom directory
    const app1 = makeMockApp({ root, isPackaged: true })
    const ctx1 = initStorageContext({
      app: app1,
      execPath: path.join(installDir, 'Aieyra with.exe'),
      argv: ['Aieyra with.exe'],
    })
    assert.equal(ctx1.portable, true)
    assert.equal(ctx1.custom, true)
    assert.equal(ctx1.dataRoot, migratedData)
    assert.equal(app1.getPath('userData'), path.join(migratedData, 'profile'))
    assert.deepEqual(fs.readFileSync(path.join(migratedData, 'store', 'workbench.sqlite3')), dbContent)
    assert.equal(fs.readFileSync(path.join(migratedData, 'profile', 'Cache', 'blob.bin'), 'utf8'), 'cached-image')
    assert.equal(fs.existsSync(path.join(migratedData, 'profile', 'SingletonLock')), false)
    assert.equal(fs.existsSync(path.join(installDir, 'pending-migration.json')), false)
    assert.equal(fs.existsSync(path.join(installDir, 'data-location.json')), true)
    assert.equal(fs.existsSync(defaultData), false)

    // 2. Subsequent boot stays permanently on migrated directory
    const app2 = makeMockApp({ root, isPackaged: true })
    const ctx2 = initStorageContext({
      app: app2,
      execPath: path.join(installDir, 'Aieyra with.exe'),
      argv: ['Aieyra with.exe'],
    })
    assert.equal(ctx2.custom, true)
    assert.equal(ctx2.dataRoot, migratedData)

    // 3. Reset migration moves data back to <InstallDir>\data and deletes data-location.json
    fs.writeFileSync(
      path.join(installDir, 'pending-migration.json'),
      JSON.stringify({ from: migratedData, to: defaultData }),
      'utf8'
    )
    const app3 = makeMockApp({ root, isPackaged: true })
    const ctx3 = initStorageContext({
      app: app3,
      execPath: path.join(installDir, 'Aieyra with.exe'),
      argv: ['Aieyra with.exe'],
    })
    assert.equal(ctx3.custom, false)
    assert.equal(ctx3.dataRoot, defaultData)
    assert.equal(fs.existsSync(path.join(installDir, 'data-location.json')), false)
    assert.deepEqual(fs.readFileSync(path.join(defaultData, 'store', 'workbench.sqlite3')), dbContent)
    assert.equal(fs.existsSync(migratedData), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('invalid nested migration fails safely, records migration-error.json, and preserves original data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'with-migrate-err-'))
  try {
    const installDir = path.join(root, 'App')
    const defaultData = path.join(installDir, 'data')
    fs.mkdirSync(path.join(defaultData, 'store'), { recursive: true })
    fs.writeFileSync(path.join(defaultData, 'store', 'workbench.sqlite3'), 'keep-me')
    fs.writeFileSync(
      path.join(installDir, 'pending-migration.json'),
      JSON.stringify({ from: defaultData, to: path.join(defaultData, 'nested') }),
      'utf8'
    )

    const mockApp = makeMockApp({ root, isPackaged: true })
    const ctx = initStorageContext({
      app: mockApp,
      execPath: path.join(installDir, 'Aieyra with.exe'),
      argv: ['Aieyra with.exe'],
    })
    assert.equal(ctx.dataRoot, defaultData)
    assert.equal(fs.readFileSync(path.join(defaultData, 'store', 'workbench.sqlite3'), 'utf8'), 'keep-me')
    assert.equal(fs.existsSync(path.join(installDir, 'pending-migration.json')), false)
    assert.equal(fs.existsSync(path.join(installDir, 'migration-error.json')), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
