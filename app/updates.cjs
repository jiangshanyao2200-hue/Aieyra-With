'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {randomInt,randomUUID} = require('node:crypto')
const {inflateRawSync} = require('node:zlib')
const {execFileSync} = require('node:child_process')
const {setImmediate:yieldToUI} = require('node:timers/promises')
const feed = require('./feed.cjs')
const {digest,files,compare,reject} = feed

function directory(dir) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700})
  if (!fs.lstatSync(dir).isDirectory()) reject()
  return dir
}
function bounded(file, size, exact=false) {
  const stat=fs.lstatSync(file)
  if (!stat.isFile() || stat.size>size || (exact && stat.size!==size)) reject()
  return fs.readFileSync(file)
}
function atomic(file, data) {
  const temp=file+'.'+randomUUID()+'.tmp'
  try {
    fs.writeFileSync(temp,data,{flag:'wx',flush:true,mode:0o600})
    fs.renameSync(temp,file)
  } finally {try {fs.unlinkSync(temp)} catch {}}
}
function getUpdateSession(electron) {
  const ses = electron.session.fromPartition('with-hub-net', { cache: false })
  if (!ses.__withHeaderSanitized) {
    ses.__withHeaderSanitized = true
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestHeaders = { ...details.requestHeaders }
      for (const key of Object.keys(requestHeaders)) {
        if (/^(sec-fetch-|origin|referer)/i.test(key)) delete requestHeaders[key]
      }
      callback({ requestHeaders })
    })
  }
  return ses
}
function getViaElectronNet(electron, url, size, signal, headers) {
  const { net } = electron
  return new Promise((resolve, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason || Error('aborted'))
      return
    }
    const req = net.request({
      url,
      method: 'GET',
      session: getUpdateSession(electron),
      redirect: 'error',
      useSessionCookies: false,
    })
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined && v !== '') req.setHeader(k, String(v))
    }
    req.removeHeader('Sec-Fetch-Site')
    req.removeHeader('Origin')
    req.setHeader('Cache-Control', 'no-store')
    let settled = false
    const done = (fn, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      fn(val)
    }
    const onAbort = () => {
      req.abort()
      done(rejectPromise, signal.reason || Error('aborted'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      req.abort()
      done(rejectPromise, Error('Update server timeout'))
    }, 25000)
    req.once('error', (err) => done(rejectPromise, err))
    req.once('abort', () => done(rejectPromise, Error('aborted')))
    req.once('response', (res) => {
      if (res.statusCode === 401 || res.statusCode === 403) {
        req.abort()
        done(rejectPromise, Object.assign(Error('Sign in required for updates'), { code: 'AUTH_REQUIRED' }))
        return
      }
      const cl = Array.isArray(res.headers?.['content-length']) ? res.headers['content-length'][0] : res.headers?.['content-length']
      if (res.statusCode !== 200 || Number(cl) > size) {
        req.abort()
        done(rejectPromise, Error('Update server unavailable'))
        return
      }
      let length = 0
      const chunks = []
      res.on('data', (buf) => {
        if ((length += buf.length) > size) {
          req.abort()
          done(rejectPromise, Error('Update payload too large'))
          return
        }
        chunks.push(buf)
      })
      res.once('error', (err) => done(rejectPromise, err))
      res.once('end', () => done(resolve, Buffer.concat(chunks, length)))
    })
    req.end()
  })
}
async function get(name, size, signal, extraHeaders = {}) {
  const headers = { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity', 'X-With-Client': '1', ...extraHeaders }
  let electronMod = null
  if (process.versions?.electron) {
    try {
      const electron = require('electron')
      if (electron?.net?.request && electron?.session?.fromPartition && electron.app?.isReady?.()) {
        electronMod = electron
      }
    } catch {}
  }
  if (electronMod) {
    return getViaElectronNet(electronMod, feed.origin + name, size, signal, headers)
  }
  const res=await fetch(feed.origin+name,{
    redirect:'error',credentials:'omit',cache:'no-store',
    headers,
    signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])
  })
  if (res.status===401 || res.status===403) {
    await res.body?.cancel().catch(()=>{})
    throw Object.assign(Error('Sign in required for updates'),{code:'AUTH_REQUIRED'})
  }
  if (res.status!==200 || !res.body || Number(res.headers.get('content-length'))>size) {
    await res.body?.cancel()
    throw Error('Update server unavailable')
  }
  let length=0
  const chunks=[]
  for await (const buf of res.body) {
    if ((length+=buf.length)>size) reject()
    chunks.push(buf)
  }
  return Buffer.concat(chunks,length)
}
function validateHost(binary, version) {
  const result=execFileSync(binary,['--version'],{windowsHide:true,encoding:'utf8',timeout:6000,maxBuffer:4096})
  if (result.trim()!=='Aieyra with '+version+' (windows/amd64)') reject()
}
function unpack(buf,[sha,size,packed]) {
  if(buf.length!==packed)reject()
  let chunk
  try {chunk=inflateRawSync(buf,{maxOutputLength:size})} catch {reject()}
  if (chunk.length!==size || digest(chunk)!==sha)reject()
  return chunk
}

// Dependencies other than the immutable install paths come only from the main
// process. The renderer can request status, checking or a preference change.
function updater({root,binary,base,key=feed.pinned(),request=get,now=Date.now,probe=validateHost}) {
  directory(root)
  const cache=directory(path.join(root,'blocks'))
  const releases=directory(path.join(root,'versions'))
  const stateFile=path.join(root,'state.json')
  let state={}
  try {
    const parsed=JSON.parse(bounded(stateFile,8192))
    if (parsed && typeof parsed==='object' && !Array.isArray(parsed)) state=parsed
  } catch {}
  if (!Number.isInteger(state.bucket) || state.bucket<0 || state.bucket>=100) state.bucket=randomInt(100)
  for(const k of ['active','previous','pending','trial','lastId']) if(!feed.validHash(state[k]))delete state[k]
  if (!Number.isSafeInteger(state.serial) || state.serial<0) state.serial=0
  const save=()=>atomic(stateFile,JSON.stringify(state))
  const stock={id:null,version:base,binary,shell:path.join(__dirname,'shell.cjs'),dir:__dirname}
  let running=stock, phase='idle',percent=0,networkBytes=0, controller, timer, inFlight, inFlightManual=false
  let closed=false, lastCheck=0, authProvider=null, pendingHotReloadable=false
  function setAuthProvider(fn) { authProvider = typeof fn === 'function' ? fn : null }
  function canHotSwap(candidate) {
    if (!candidate || !candidate.dir || !running?.dir) return false
    try {
      for (const name of files.slice(1)) {
        const cur = fs.readFileSync(path.join(running.dir, name))
        const nxt = fs.readFileSync(path.join(candidate.dir, name))
        if (digest(cur) !== digest(nxt)) return false
      }
      return true
    } catch { return false }
  }
  const dirOf=id=>{
    if(!feed.validHash(id))reject()
    return path.join(releases,id)
  }
  function inspect(id,installed) {
    if(!id)return stock
    const dir=dirOf(id)
    if(!fs.lstatSync(dir).isDirectory())reject()
    const entries=fs.readdirSync(dir)
    if(entries.length!==files.length+1 || entries.some(f=>f!=='manifest.json'&&!files.includes(f))) reject()
    const m=feed.readManifest(bounded(path.join(dir,'manifest.json'),feed.limit),key,now(),installed)
    if (m.id!==id || !m.rollout || compare(m.base,base)>0 || compare(m.version,base)<=0)reject()
    for (const f of m.files) {
      if (digest(bounded(path.join(dir,f.name),f.size,true))!==f.sha)reject()
    }
    return {id,dir,binary:path.join(dir,files[0]),shell:path.join(dir,'shell.cjs'),version:m.version,
      serial:m.serial,note:m.note}
  }
  function cancelPending() {
    delete state.pending
    delete state.next
    delete state.nextNote
    pendingHotReloadable = false
  }
  // Delete only our own exact names. Unknown files and links are never followed.
  function removeRelease(dir) {
    try {
      if (!fs.lstatSync(dir).isDirectory())return
      for(const name of [...files,'manifest.json']) {
        try {fs.unlinkSync(path.join(dir,name))}catch{}
      }
      fs.rmdirSync(dir)
    } catch {}
  }
  function collect() {
    const keep=new Set([running.id,state.active,state.previous,state.pending,state.trial])
    try {
      for(const id of fs.readdirSync(releases)) {
        if(!keep.has(id) && (feed.validHash(id)||/^stage-[a-f0-9-]{36}$/.test(id)))removeRelease(path.join(releases,id))
      }
    } catch {}
  }
  function trim(keep) {
    for(const f of fs.readdirSync(cache)) {
      if((feed.validHash(f)&&!keep.has(f)) || /^[a-f0-9]{64}\.[a-f0-9-]{36}\.tmp$/.test(f)) {
        try {fs.unlinkSync(path.join(cache,f))}catch{}
      }
    }
  }
  function markBad(version, id) {
    if (version) state.failed=version
    if (id) state.failedId=id
    state.restored=true
    delete state.trial
    cancelPending()
    phase='restored'
    save()
  }
  function boot() {
    if(state.trial)markBad(state.next, state.trial)
    if(state.restored)phase='restored'
    if(state.active) {
      try {running=inspect(state.active,true)}
      catch {
        try {running=inspect(state.previous,true)} catch {running=stock}
        state.active=running.id
        delete state.previous
        state.restored=true
        phase='restored'
        save()
      }
    }
    if(state.pending) {
      try {
        const candidate=inspect(state.pending,false)
        if(candidate.serial!==state.serial || candidate.id!==state.lastId ||
            compare(candidate.version,running.version)<=0 ||
            state.failed===candidate.version || state.failedId===candidate.id) reject()
        probe(candidate.binary,candidate.version)
        // Leave the known good pointer unchanged until React reports a usable UI.
        state.trial=candidate.id
        save()
        running=candidate
        phase='starting'
      } catch {markBad(state.next, state.pending)}
    }
    collect()
    return running
  }
  function healthy() {
    if(!running.id || running.id!==state.trial)return
    state.previous=state.active
    state.active=running.id
    delete state.trial
    delete state.failed
    delete state.failedId
    delete state.restored
    cancelPending()
    save()
    phase='idle'
    collect()
  }
  function failed() {
    if(!running.id)return false
    if(state.active===running.id) {
      state.active=state.previous
      delete state.previous
    }
    markBad(running.version, running.id)
    return true
  }
  async function stage(m,envelope,signal,headers) {
    const target=dirOf(m.id)
    const wanted=new Set(m.files.flatMap(f=>f.blocks.map(b=>b[0])))
    const total=m.files.reduce((s,f)=>s+f.size,0)
    let done=0
    trim(wanted)
    const temp=directory(path.join(releases,'stage-'+randomUUID()))
    try {
      for(const f of m.files) {
        signal.throwIfAborted()
        const chunks=new Map()
        const source=f.name===files[0]?running.binary:path.join(running.dir,f.name)
        const previous=fs.readFileSync(source)
        for(const block of feed.split(previous))chunks.set(digest(block),block)
        const out=Buffer.alloc(f.size)
        let offset=0
        for(const block of f.blocks) {
          signal.throwIfAborted()
          const [sha,size,packed]=block
          let bytes=chunks.get(sha)
          if(!bytes) {
            const cached=path.join(cache,sha)
            try { bytes=unpack(bounded(cached,packed,true),block) }
            catch {
              const body=await request('blocks/'+sha+'.deflate',packed,signal,headers)
              signal.throwIfAborted()
              bytes=unpack(body,block)
              atomic(cached,body)
              networkBytes+=body.length
            }
          }
          if(bytes.length!==size)reject()
          bytes.copy(out,offset)
          offset+=size
          done+=size
          percent=Math.floor(100*done/total)
          await yieldToUI()
        }
        if (digest(out)!==f.sha)reject()
        fs.writeFileSync(path.join(temp,f.name),out,{flag:'wx',flush:true,mode:0o600})
      }
      signal.throwIfAborted()
      if(now()>=m.expires)reject()
      fs.writeFileSync(path.join(temp,'manifest.json'),envelope,{flag:'wx',flush:true,mode:0o600})
      if (fs.existsSync(target))removeRelease(target)
      fs.renameSync(temp,target)
      state.pending=m.id
      state.next=m.version
      state.nextNote=m.note
      state.lastId=m.id
      state.serial=m.serial
      save()
      pendingHotReloadable = canHotSwap({ dir: target })
      phase='ready'
      collect()
      try {trim(new Set())}catch{}
    } finally {removeRelease(temp)}
  }
  async function run(signal) {
    let headers = undefined
    if (authProvider) {
      headers = await authProvider()
      if (!headers) {
        phase = 'auth_required'
        return
      }
    }
    phase='checking'
    percent=networkBytes=0
    const bytes=await request(feed.indexName+'?t='+Math.floor(now()/60000),feed.limit,signal,headers)
    signal.throwIfAborted()
    const m=feed.readManifest(bytes,key,now())
    if(m.serial<state.serial || (m.serial===state.serial && state.lastId!==m.id))reject()
    const already=state.pending===m.id
    if(!already)cancelPending()
    state.checked=now()
    if(!m.rollout || state.bucket>=m.rollout){state.lastId=m.id;state.serial=m.serial;save();phase='waiting';return}
    if(compare(m.version,running.version)<=0){state.lastId=m.id;state.serial=m.serial;save();phase=state.restored?'restored':'current';return}
    if(compare(m.base,base)>0){state.lastId=m.id;state.serial=m.serial;save();phase='base';return}
    if(m.version===state.failed || m.id===state.failedId){state.lastId=m.id;state.serial=m.serial;save();phase='restored';return}
    if(already){pendingHotReloadable = canHotSwap({ dir: dirOf(m.id) });save();phase='ready';return}
    save()
    phase='downloading'
    await stage(m,bytes,signal,headers)
  }
  function hotSwap() {
    if (!state.pending) return { ok: false, mode: 'none' }
    let candidate
    try {
      candidate = inspect(state.pending, false)
      if (candidate.serial !== state.serial || candidate.id !== state.lastId ||
          compare(candidate.version, running.version) <= 0 ||
          state.failed === candidate.version || state.failedId === candidate.id) reject()
      probe(candidate.binary, candidate.version)
    } catch {
      markBad(state.next, state.pending)
      return { ok: false, mode: 'failed' }
    }
    if (!canHotSwap(candidate)) {
      return { ok: true, mode: 'relaunch', version: candidate.version }
    }
    const prevRunning = running
    state.trial = candidate.id
    save()
    running = candidate
    phase = 'applying'
    return {
      ok: true,
      mode: 'hot',
      version: candidate.version,
      candidate,
      rollback() {
        running = prevRunning
        markBad(candidate.version, candidate.id)
      },
    }
  }
  function status() {
    return {version:running.version,base,phase,automatic:state.automatic!==false,percent,
      checked:state.checked || 0,next:state.pending?state.next:undefined,note:state.pending?state.nextNote:running.note,
      networkBytes,hotReloadable:Boolean(state.pending && pendingHotReloadable)}
  }
  function check(manual=false) {
    if(inFlight)return inFlight
    const cooldown = manual ? 5000 : 15000
    if(closed || state.trial || (lastCheck && now()-lastCheck<cooldown))return Promise.resolve(status())
    lastCheck=now()
    inFlightManual=Boolean(manual)
    controller=new AbortController()
    inFlight=run(controller.signal).catch(err=>{
      phase=controller.signal.aborted?'idle':err.code==='AUTH_REQUIRED'?'auth_required':err.code==='INTEGRITY'?'invalid':
        ['ENOSPC','EPERM','EACCES','EROFS'].includes(err.code)?'storage':'offline'
    }).finally(()=>{controller=inFlight=undefined;inFlightManual=false}).then(status)
    return inFlight
  }
  function schedule(first=true) {
    clearTimeout(timer)
    if(closed || state.automatic===false)return
    const wait=first?randomInt(20000,60000):randomInt(3*3600000,4*3600000)
    timer=setTimeout(async()=>{
      await check(false)
      schedule(false)
    },wait)
    timer.unref()
  }
  function command(action) {
    if (action==='check')void check(true)
    if (action==='enable'||action==='disable') {
      const prev=state.automatic
      state.automatic=action==='enable'
      try {save()}catch{state.automatic=prev;phase='storage';return status()}
      if(!state.automatic && !inFlightManual)controller?.abort()
      schedule()
    }
    return status()
  }
  function stop() {closed=true;clearTimeout(timer);controller?.abort()}
  return {boot,healthy,failed,hotSwap,check,schedule,command,status,stop,setAuthProvider}
}
module.exports={updater,get,validateHost}
