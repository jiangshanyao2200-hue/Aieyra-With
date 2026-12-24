'use strict'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const root=path.resolve(__dirname,'..')
const web='shared/'
const file=path.join(root,'build','desktop-ui.json')
function digest(entries){
  const hash=crypto.createHash('sha256')
  function read(rel){
    const full=path.resolve(root,rel)
    if(fs.statSync(full).isDirectory()){
      for(const name of fs.readdirSync(full).sort())read(rel+'/'+name)
      return
    }
    hash.update(rel).update('\0').update(crypto.createHash('sha256').update(fs.readFileSync(full)).digest())
  }
  entries.forEach(read)
  return hash.digest('hex')
}
function source(){
  const shared=['shared','LICENSE']
  return digest(['package.json','package-lock.json','tools/desktop-state.cjs','tools/ui.mjs','ui',...shared])
}
function built(start){
  if(start!==source())throw Error('界面源码在构建中发生了变化，请重新构建。')
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,JSON.stringify({source:start,assets:digest(['host/public'])}))
}
function verify(){
  if(!fs.existsSync(file))throw Error('尚无界面构建记录，请运行 npm run build。')
  const expected=JSON.parse(fs.readFileSync(file,'utf8'))
  if(expected.source!==source()||expected.assets!==digest(['host/public']))throw Error('界面源码或内置页面已改变，请重新构建。')
  const host=fs.readdirSync(path.join(root,'host')).filter(name=>name.endsWith('.go')&&!name.endsWith('_test.go')).sort().map(name=>'host/'+name)
  return digest(['build/desktop-ui.json','tools/host.mjs','go.mod','go.sum',...host])
}
function record(binary){
  fs.writeFileSync(binary+'.build.json',JSON.stringify({inputs:verify(),binary:digest([path.relative(root,binary)])}))
}
function current(binary){
  try {
    const info=JSON.parse(fs.readFileSync(binary+'.build.json','utf8'))
    return info.inputs===verify() && info.binary===digest([path.relative(root,binary)])
  } catch { return false }
}
module.exports={source,built,verify,record,current}
if(require.main===module)try{console.log(verify())}catch(e){console.error(e.message);process.exitCode=1}
