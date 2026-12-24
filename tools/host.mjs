import desktopState from './desktop-state.cjs'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import { spawnSync } from 'node:child_process'
const target=process.argv[2]||process.platform
const arch=process.argv[3]||process.arch
const goos={win32:'windows',darwin:'darwin',linux:'linux'}[target]
const goarch={x64:'amd64',arm64:'arm64'}[arch]
if (!goos||!goarch) throw new Error('Unsupported build target')
const dir=path.resolve('build',target+'-'+arch)
fs.mkdirSync(dir,{recursive:true})
const out=path.join(dir,'with-host'+(target==='win32'?'.exe':''))
const version=JSON.parse(fs.readFileSync('package.json','utf8')).version
const verify=process.argv.includes('--verify')
const dest=verify?path.join(dir,randomUUID()+'-'+path.basename(out)):out
try{
  const r=spawnSync('go',['build','-buildvcs=false','-trimpath','-ldflags=-s -w -X main.version='+version,'-o',dest,'./host'],{
    env:{...process.env,GOOS:goos,GOARCH:goarch,CGO_ENABLED:'0'},stdio:'inherit'
  })
  if(r.status!==0)throw r.error||Error('Go build failed')
  if(verify && !fs.readFileSync(out).equals(fs.readFileSync(dest)))throw Error('Host differs from rebuild: '+out)
  if(!verify)desktopState.record(out)
  console.log(out)
}finally{
  if(verify)fs.rmSync(dest,{force:true})
}
