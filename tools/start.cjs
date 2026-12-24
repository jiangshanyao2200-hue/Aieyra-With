'use strict'
// Used by source checkouts. An installed program launches its own runtime directly.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const state = require('./desktop-state.cjs')
const root = path.resolve(__dirname,'..')
process.chdir(root)
const host = path.join(root,'build/win32-x64/with-host.exe')
const mode = process.argv[2]
const run = (file,...args) => execFileSync(process.execPath,[file,...args],{cwd:root,stdio:'inherit',windowsHide:true})
if (process.platform !== 'win32' || process.arch !== 'x64' || !['desktop','web'].includes(mode)){
  throw Error('Windows x64 launcher expected')
}
if (Number(process.versions.node.split('.')[0])<24) throw Error('请安装 Node.js 24 或更高版本。')
if (mode==='desktop' && !fs.existsSync('node_modules/electron/dist/electron.exe')) {
  run('node_modules/electron/install.js')
  if (!fs.existsSync('node_modules/electron/dist/electron.exe')) throw Error('Electron 未就绪。')
}
if(!state.current(host)){
  const lock=path.join(root,'build','startup.lock')
  fs.mkdirSync(path.dirname(lock),{recursive:true})
  try{ fs.mkdirSync(lock) } catch (err){
    if(err.code==='EEXIST') throw Error('另一个启动器正在准备程序，请稍后再试。')
    throw err
  }
  try {
    if(!state.current(host)){
      try { state.verify() } catch { run('tools/ui.mjs') }
      run('tools/host.mjs')
      if(!state.current(host))throw Error('本地主机构建校验失败。')
    }
  } finally { fs.rmdirSync(lock) }
}
const expected='Aieyra with '+require('../package.json').version+' (windows/amd64)'
if(execFileSync(host,['--version'],{encoding:'utf8',windowsHide:true}).trim()!==expected)throw Error('启动版本不一致。')
console.log(expected+' · '+mode)
