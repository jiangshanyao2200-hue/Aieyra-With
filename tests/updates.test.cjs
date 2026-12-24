'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const os=require('node:os')
const fs=require('node:fs')
const {generateKeyPairSync,randomBytes}=require('node:crypto')
const {build,sign}=require('../tools/update-release.cjs')
const {updater}=require('../app/updates.cjs')
const feed=require('../app/feed.cjs')
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const version='0.3.2'
const base='0.3.1'
const contents=Object.fromEntries(feed.files.map((name,i)=>[name,i?Buffer.from(name):randomBytes(1400000)]))
const initial=build({version,base,serial:9,note:'测试',key:privateKey,contents,rollout:100})
const edit=(partial)=>({...initial,envelope:sign({...initial.raw,...partial},privateKey)})
function scenario(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'with-upgrade-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const binary=path.join(root,'original.exe')
  const state=()=>JSON.parse(fs.readFileSync(path.join(root,'state.json')))
  fs.writeFileSync(binary,Buffer.from('previous release'))
  const s={root,state,published:initial,now:initial.raw.issued,fetches:[],hits:[],probes:[],attempt:0}
  s.open=()=>updater({root,binary,base,key:publicKey,probe:(file,v)=>{
    s.probes.push(v)
    if(s.badProbe)throw Error('bad binary')
  },now:()=>s.now,request:async(name,max,signal)=>{
    s.hits.push(name)
    assert(!signal.aborted)
    if(s.offline)throw Error('offline')
    if(name.startsWith(feed.indexName+'?'))return s.published.envelope
    s.fetches.push(name)
    if(s.break===++s.attempt)throw Error('interrupted')
    const bytes=s.published.blobs.get(name)
    assert.equal(bytes.length,max)
    return s.corrupt?Buffer.alloc(max):bytes
  }})
  return s
}
test('numeric version ordering and bounded block reuse after insertion',()=>{
  assert(feed.compare('1.10.0','1.9.99')>0)
  assert.throws(()=>feed.compare('1.3.2-rc','1.2.9'))
  const bytes=randomBytes(4*1024*1024)
  const split=data=>Array.from(feed.split(data),feed.digest)
  const chunks=new Set(split(bytes))
  assert(split(Buffer.concat([Buffer.alloc(23),bytes])).filter(x=>chunks.has(x)).length>=2)
})
test('pinned signature, domain, expiration, platform, limits and fixed file names',()=>{
  const check=x=>feed.readManifest(x,publicKey)
  assert.equal(check(initial.envelope).version,version)
  assert.throws(()=>feed.readManifest(initial.envelope,feed.pinned()))
  const corrupt=Buffer.from(initial.envelope)
  corrupt[45]^=5
  assert.throws(()=>check(corrupt))
  for(const patch of [{channel:'preview'},{format:2},{target:'darwin-arm64'},{rollout:101},
    {app:'other'},{version:'../../payload'},{serial:0},{issued:Date.now()+7*60*1000},
    {expires:initial.raw.issued+1,issued:initial.raw.issued-1000},
    {files:initial.raw.files.slice(1)},
    {files:[{...initial.raw.files[0],name:'../evil'},...initial.raw.files.slice(1)]},
    {files:[{...initial.raw.files[0],size:999999999},...initial.raw.files.slice(1)]},
    {files:[{...initial.raw.files[0],blocks:[['../',0,-1]]},...initial.raw.files.slice(1)]}
  ]) assert.throws(()=>check(edit(patch).envelope))
  assert.throws(()=>check(Buffer.alloc(feed.limit+1)))
})
test('background never swaps running files, concurrent checks coalesce, commit only after mount',async t=>{
  const s=scenario(t), a=s.open()
  assert.equal(a.boot().version,base)
  const first=a.check()
  assert.equal(a.check(),first)
  assert.equal((await first).phase,'ready')
  assert.equal(a.status().version,base)
  assert.deepEqual(s.probes,[])
  assert(!s.state().active)
  const b=s.open()
  const current=b.boot()
  assert.equal(current.version,version)
  assert.equal(s.state().trial,current.id)
  assert.deepEqual(fs.readFileSync(current.binary),contents[feed.files[0]])
  b.healthy()
  assert.equal(s.state().active,current.id)
  s.now+=91*86400000
  s.offline=true
  const c=s.open()
  assert.equal(c.boot().version,version)
  assert.equal((await c.check()).phase,'offline')
  assert.equal(c.status().version,version)
})
test('resume verified blocks on the next launch after interrupted transfer',async t=>{
  const s=scenario(t)
  s.break=2
  assert.equal((await s.open().check()).phase,'offline')
  assert(!s.state().pending)
  assert.equal((await s.open().check()).phase,'ready')
  assert.equal(s.fetches.filter(p=>p===s.fetches[0]).length,1)
})
test('malformed compressed data never starts a trial',async t=>{
  const s=scenario(t)
  s.corrupt=true
  assert.equal((await s.open().check()).phase,'invalid')
  assert.equal(s.open().boot().version,base)
  assert.deepEqual(s.probes,[])
})
test('profile pause survives exit, check on demand still works, rollout 0 cancels a queued version',async t=>{
  const s=scenario(t)
  const a=s.open()
  a.command('disable')
  assert.equal(s.open().status().automatic,false)
  assert.equal((await a.check()).phase,'ready')
  s.published=edit({serial:10,rollout:0})
  assert.equal((await s.open().check()).phase,'waiting')
  assert.equal(s.open().boot().version,base)
  s.published=initial
  assert.equal((await s.open().check()).phase,'invalid')
  s.published=edit({serial:10,rollout:100})
  assert.equal((await s.open().check()).phase,'invalid')
})
test('bad host probe, expired pending, and local tampering fail before launch',async t=>{
  for(const which of ['probe','expired','tamper','extra']){
    const s=scenario(t)
    await s.open().check()
    const dir=path.join(s.root,'versions',s.state().pending)
    if(which==='probe')s.badProbe=true
    if(which==='expired')s.now+=61*86400000
    if(which==='tamper')fs.appendFileSync(path.join(dir,'shell.cjs'),' ')
    if(which==='extra')fs.writeFileSync(path.join(dir,'untrusted.cjs'),'')
    assert.equal(s.open().boot().version,base)
    assert(!s.state().pending)
    assert.equal(s.probes.length,which==='probe'?1:0)
  }
})
test('unconfirmed trial falls back, never repeats a failed version, later version recovers',async t=>{
  const s=scenario(t)
  await s.open().check()
  assert.equal(s.open().boot().version,version)
  const fallback=s.open()
  assert.equal(fallback.boot().version,base)
  assert.equal((await fallback.check()).phase,'restored')
  s.published=edit({serial:10,version:'0.3.3'})
  assert.equal((await s.open().check()).phase,'ready')
  const next=s.open()
  assert.equal(next.boot().version,'0.3.3')
  next.healthy()
  assert.equal(s.open().boot().version,'0.3.3')
})
test('the second trial may fail without losing the first good update',async t=>{
  const s=scenario(t)
  await s.open().check()
  const b=s.open()
  b.boot()
  b.healthy()
  s.published=edit({serial:10,version:'0.3.3'})
  s.fetches=[]
  assert.equal((await b.check()).phase,'ready')
  assert.equal(s.fetches.length,0)
  const c=s.open()
  assert.equal(c.boot().version,'0.3.3')
  assert(c.failed())
  assert.equal(s.open().boot().version,version)
})
test('incompatible base and rollback attempt never fetch executable blocks',async t=>{
  const s=scenario(t)
  s.published=edit({base:'0.4.0'})
  assert.equal((await s.open().check()).phase,'base')
  s.published=edit({serial:11,version:'0.2.9'})
  assert.equal((await s.open().check()).phase,'current')
  assert.equal(s.fetches.length,0)
})

test('the same rollout bucket is used on every launch and no download occurs outside the cohort',async t=>{
  const s=scenario(t)
  s.published=edit({rollout:0})
  await s.open().check()
  const bucket=s.state().bucket
  s.published=edit({serial:10,rollout:bucket})
  assert.equal((await s.open().check()).phase,'waiting')
  assert.equal(s.fetches.length,0)
  s.published=edit({serial:11,rollout:bucket+1})
  assert.equal((await s.open().check()).phase,'ready')
  assert.equal(s.state().bucket,bucket)
})
test('cancel a background transfer without leaving a pending version',async t=>{
  const s=scenario(t)
  const service=s.open()
  service.boot()
  const done=service.check()
  await new Promise(resolve=>setImmediate(resolve))
  service.command('disable')
  await done
  assert(!s.state().pending)
  assert.equal(s.open().boot().version,base)
  assert.equal(s.state().automatic,false)
})
test('even confirmed releases are rechecked before loading their shell',async t=>{
  const s=scenario(t)
  await s.open().check()
  const second=s.open()
  second.boot()
  second.healthy()
  s.published=edit({serial:12,version:'0.3.4'})
  await second.check()
  const third=s.open()
  const runtime=third.boot()
  third.healthy()
  assert.equal(runtime.version,'0.3.4')
  fs.appendFileSync(runtime.shell,'unverified')
  const fallback=s.open()
  assert.equal(fallback.boot().version,version)
  assert.equal(fallback.status().phase,'restored')
})
test('unreadable state and unknown local paths never select a custom executable',t=>{
  const s=scenario(t)
  const f=path.join(s.root,'state.json')
  fs.writeFileSync(f,'{')
  assert.equal(s.open().boot().version,base)
  fs.writeFileSync(f,JSON.stringify({active:'../../other',pending:'C:/foreign',previous:'..'}))
  assert.equal(s.open().boot().version,base)
  assert.equal(s.probes.length,0)
})
test('auth provider blocks unauthenticated checks with zero network fetches and passes headers once signed in',async t=>{
  const s=scenario(t)
  const seenHeaders=[]
  let signedIn=false
  const svc=updater({
    root:s.root,binary:path.join(s.root,'original.exe'),base,key:publicKey,now:()=>s.now,
    probe:(b,v)=>{s.probes.push({b,v})},
    request:async(name,_size,_sig,headers)=>{
      seenHeaders.push({name,headers})
      if(name.startsWith(feed.indexName))return s.published.envelope
      return s.published.blobs.get(name)
    },
  })
  svc.setAuthProvider(()=>signedIn?{'X-With-Client':'1','X-With-Session':'live-session-abc'}:null)
  const r1=await svc.check(true)
  assert.equal(r1.phase,'auth_required')
  assert.equal(seenHeaders.length,0)
  signedIn=true
  s.now+=6000
  const r2=await svc.check(true)
  assert.equal(r2.phase,'ready')
  assert(seenHeaders.length>=2)
  assert.equal(seenHeaders[0].headers['X-With-Session'],'live-session-abc')
})
test('hotSwap enables zero-flicker in-window swap for host-only updates and falls back to relaunch when shell changes',async t=>{
  const s=scenario(t)
  const appDir=path.resolve(__dirname,'..','app')
  const hostOnlyContents=Object.fromEntries(feed.files.map((name,i)=>[name,i?fs.readFileSync(path.join(appDir,name)):randomBytes(1400000)]))
  s.published=build({version:'0.3.7',base,serial:12,note:'仅热更主机与界面',key:privateKey,contents:hostOnlyContents,rollout:100})
  const svc=s.open()
  const st=await svc.check(true)
  assert.equal(st.phase,'ready')
  assert.equal(st.hotReloadable,true)
  const swap=svc.hotSwap()
  assert.equal(swap.ok,true)
  assert.equal(swap.mode,'hot')
  assert.equal(swap.version,'0.3.7')
  assert.equal(svc.status().phase,'applying')
  svc.healthy()
  assert.equal(svc.status().version,'0.3.7')
  assert.equal(svc.status().phase,'idle')

  // Next update modifies shell.cjs -> requires clean relaunch instead of host-only hot swap
  const shellChanged={...hostOnlyContents,'shell.cjs':Buffer.from('changed-shell-runtime\n')}
  s.published=build({version:'0.3.8',base,serial:13,note:'主进程壳更新',key:privateKey,contents:shellChanged,rollout:100})
  s.now+=16000
  const st2=await svc.check(true)
  assert.equal(st2.phase,'ready')
  assert.equal(st2.hotReloadable,false)
  const swap2=svc.hotSwap()
  assert.equal(swap2.ok,true)
  assert.equal(swap2.mode,'relaunch')
})
test('failed hotSwap rolls back cleanly to previous version and blocks retrying bad release',async t=>{
  const s=scenario(t)
  const appDir=path.resolve(__dirname,'..','app')
  const hostOnlyContents=Object.fromEntries(feed.files.map((name,i)=>[name,i?fs.readFileSync(path.join(appDir,name)):randomBytes(1400000)]))
  s.published=build({version:'0.3.7',base,serial:12,note:'热更回滚测试',key:privateKey,contents:hostOnlyContents,rollout:100})
  const svc=s.open()
  await svc.check(true)
  const swap=svc.hotSwap()
  assert.equal(swap.mode,'hot')
  swap.rollback()
  assert.equal(svc.status().version,base)
  assert.equal(svc.status().phase,'restored')
  assert.equal(svc.status().next,undefined)
})
