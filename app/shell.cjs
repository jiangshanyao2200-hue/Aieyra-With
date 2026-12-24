'use strict'
const { app, BrowserWindow, dialog, Menu, screen, ipcMain, WebContentsView, safeStorage, session, net, shell } = require('electron')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')
const crypto = require('node:crypto')
const fs = require('node:fs')

// The OS wraps a random application key. No account data or login password enters
// Electron's settings. If OS protection is unavailable, keep the login in memory.
function desktopKey() {
  try {
    if (!safeStorage.isEncryptionAvailable() || !['win32','darwin'].includes(process.platform)) return null
    const file = path.join(app.getPath('userData'), 'with-device.v1')
    let key
    if (fs.existsSync(file)) {
      key = safeStorage.decryptString(fs.readFileSync(file))
    } else {
      key = crypto.randomBytes(32).toString('base64')
      fs.mkdirSync(path.dirname(file), {recursive:true,mode:0o700})
      fs.writeFileSync(file, safeStorage.encryptString(key), {flag:'wx',mode:0o600})
    }
    return Buffer.from(key,'base64').length===32 ? key : null
  } catch { return null }
}

// The OCR process receives only the selected, rasterized attachment on
// standard input. The program is constant and cannot execute document text.
const recognizeScript = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
$method=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1}|Select-Object -First 1
function Wait-EyraOperation($op,[type]$type) {
  $method.MakeGenericMethod($type).Invoke($null,@($op)).GetAwaiter().GetResult()
}
$stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$writer=[Windows.Storage.Streams.DataWriter,Windows.Foundation,ContentType=WindowsRuntime]::new($stream)
$writer.WriteBytes([Convert]::FromBase64String([Console]::In.ReadToEnd()))
Wait-EyraOperation $writer.StoreAsync() ([uint32]) | Out-Null
$writer.DetachStream() | Out-Null
$stream.Seek(0)
$decoder=Wait-EyraOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
if ($decoder.PixelWidth * $decoder.PixelHeight -gt 16000000) {exit 1}
$bitmap=Wait-EyraOperation $decoder.GetSoftwareBitmapAsync() ([Windows.Graphics.Imaging.SoftwareBitmap])
$ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$text=Wait-EyraOperation $ocr.RecognizeAsync($bitmap) ([Windows.Media.Ocr.OcrResult])
[Console]::Write($text.Text)
`
let activeOcr = 0
function opticalText(value) {
  if (process.platform!=='win32' || activeOcr>=2 || typeof value!=='string'||value.length>4200000||!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value)) return ''
  activeOcr++
  return new Promise(resolve=>{
    let settled = false
    const finish = (out) => {
      if (settled) return
      settled = true
      activeOcr = Math.max(0, activeOcr - 1)
      resolve(out)
    }
    const p=spawn(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',recognizeScript],
      {windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:18000})
    let text=''
    p.stdout.setEncoding('utf8')
    p.stdout.on('data',part=>{if(text.length<24000) text+=part})
    p.once('error',()=>finish(''))
    p.once('close',code=>finish(code===0?text.trim().slice(0,24000):''))
    p.stdin.on('error',()=>{})
    p.stdin.end(value.slice(value.indexOf(',')+1))
  })
}
async function publicSearch(query,stop) {
  if(typeof query!=='string' || !query.trim() || query.length>260 || /[\r\n]|https?:\/\/|\S+@\S+|Bearer |sk-|[a-z]:\\/i.test(query))return ''
  const target=new URL('https://www.bing.com/search')
  target.searchParams.set('format','rss')
  target.searchParams.set('q',query)
  const signal=AbortSignal.any([stop,AbortSignal.timeout(12000)])
  const result=await (async ()=>{
    const first=await fetch(target,{redirect:'manual',credentials:'omit',signal})
    if(![301,302,307,308].includes(first.status))return first
    const redirect=new URL(first.headers.get('location')||'',target)
    if(redirect.origin!=='https://cn.bing.com'||redirect.pathname!=='/search')return first
    await first.body?.cancel()
    target.hostname='cn.bing.com'
    return fetch(target,{redirect:'error',credentials:'omit',signal})
  })()
  if(!result.ok || !result.body)return ''
  const chunks=[]
  let bytes=0
  for await (const chunk of result.body){
    if((bytes+=chunk.length)>262144){
      await result.body.cancel().catch(()=>{})
      return ''
    }
    chunks.push(chunk)
  }
  const xml=Buffer.concat(chunks).toString()
  return xml.includes('<rss')&&!/<!DOCTYPE|<!ENTITY/i.test(xml)?xml:''
}

// One first-party browser session owns website sign-in. Only the trusted
// host process may forward these specific requests. Browser cookies never
// enter Go, the local renderer or the command line. Chromium owns its cookie store.
async function officialTransport(binding, browser, origin, onChange, invalidate) {
  const http = require('node:http')
  const allow = new Map([
    ...['/api/aieyra/session','/api/user/logout','/api/user/workbench-profile',
      '/api/user/workbench-models','/api/user/workbench-balance'].map(p=>[p,'GET']),
    ...['/pg/workbench','/pg/workbench/responses','/pg/workbench/chat-tools','/api/user/workbench-account'].map(p=>[p,'POST'])
  ])
  const pending = new Set()
  const host = new URL(origin).hostname
  const initialCookies = await browser.cookies.get({ url: origin, name: 'session' }).catch(() => [])
  let lastSession = initialCookies[0]?.value ?? null
  let timer
  function changed() {
    invalidate()
    for (const req of pending) req.abort()
    clearTimeout(timer)
    timer = setTimeout(onChange,120)
  }
  let sessionEpoch = 0
  const watch = (_event, cookie, cause, removed) => {
    const domain = cookie.domain?.replace(/^\./, '')
    if (cookie.name !== 'session' || !domain || !(domain === host || host.endsWith('.' + domain))) return
    if (removed && cause === 'overwrite') return
    void browser.cookies.flushStore().catch(() => {})
    const next = removed ? null : (cookie.value ?? '')
    if (next === lastSession) return
    lastSession = next
    sessionEpoch++
    changed()
  }
  browser.cookies.on('changed',watch)
  let clearing
  function signOut(){
    if(!clearing){
      const epoch = ++sessionEpoch
      clearing=(async()=>{
        lastSession = null
        changed()
        await browser.clearStorageData({origin,storages:['cookies','localstorage','indexdb','serviceworkers','cachestorage']})
        await browser.cookies.flushStore()
      })().finally(()=>{
        clearing=undefined
        if(sessionEpoch===epoch){lastSession=null;changed()}
      })
    }
    return clearing
  }
  const bindingBuf = Buffer.from(binding)
  const validTransport = (raw) => {
    if (typeof raw !== 'string') return false
    const buf = Buffer.from(raw)
    return buf.length === bindingBuf.length && crypto.timingSafeEqual(buf, bindingBuf)
  }
  const server = http.createServer(async (req,res)=>{
    const deny = (code=502)=>{
      if (res.destroyed) return
      if (res.headersSent) { res.destroy();return }
      res.writeHead(code,{'Content-Type':'application/json'})
      res.end('{"success":false}')
    }
    if (!validTransport(req.headers['x-with-transport']) || req.headers.origin ||
        req.headers['sec-fetch-site'] || !req.url.startsWith('/') || req.url.startsWith('//')) return deny(403)
    try {
      const target = new URL(req.url,origin)
      if (target.origin !== origin || allow.get(target.pathname) !== req.method) return deny(403)
      let size=0
      const maxSize=(target.pathname==='/pg/workbench/responses'||target.pathname==='/pg/workbench/chat-tools')?6*1024*1024:2*1024*1024
      const parts=[]
      for await(const part of req) {
        size+=part.length
        if(size>maxSize) return deny(413)
        parts.push(part)
      }
      const logout=target.pathname==='/api/user/logout'
      const outgoing = net.request({url:target.href,method:req.method,session:browser,
        credentials:'include',redirect:'error',bypassCustomProtocolHandlers:app.isPackaged})
      if (!logout) pending.add(outgoing)
      outgoing.setHeader('Sec-Fetch-Site','same-origin')
      if (req.method==='POST') {
        outgoing.setHeader('Origin',origin)
      }
      for(const field of ['accept','content-type','accept-language','new-api-user','idempotency-key','x-workbench-max-ratio','x-workbench-cache-key']) {
        if(req.headers[field]) outgoing.setHeader(field,req.headers[field])
      }
      outgoing.setHeader('Cache-Control','no-store')
      const release = ()=>pending.delete(outgoing)
      res.once('close',()=>{release();if(!res.writableEnded) outgoing.abort()})
      outgoing.once('error',()=>deny())
      outgoing.once('abort',()=>deny(503))
      outgoing.once('response',reply=>{
        if(res.destroyed){outgoing.abort();return}
        const headers={'Cache-Control':'no-store'}
        for(const name of ['content-type','retry-after','x-workbench-fallback','x-workbench-retryable','x-oneapi-request-id']){
          const value=reply.headers[name]
          if(value) headers[name]=value
        }
        res.writeHead(reply.statusCode,headers)
        res.flushHeaders()
        reply.once('error',()=>res.destroy())
        reply.once('aborted',()=>res.destroy())
        reply.pipe(res)
        if (reply.statusCode===401 && target.pathname!=='/api/aieyra/session') onChange()
      })
      if(logout)res.once('close',()=>{void signOut().catch(onChange)})
      outgoing.end(parts.length?Buffer.concat(parts):undefined)
    } catch { deny() }
  })
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
  return {
    port:server.address().port,signOut,
    sessionValue: () => lastSession,
    async getSession() {
      if (lastSession) return lastSession
      const fresh = await browser.cookies.get({ url: origin, name: 'session' }).catch(() => [])
      if (fresh[0]?.value) lastSession = fresh[0].value
      return lastSession
    },
    close(){
      browser.cookies.off('changed',watch)
      clearTimeout(timer)
      for(const req of pending)req.abort()
      server.close()
      server.closeAllConnections()
    }
  }
}

// Home is an unprivileged top-level website in the existing window. It has
// no preload, local host headers or desktop APIs. Its partition is scoped to the official origin.
function isControlPage(url) {
  try {
    const parts=decodeURIComponent(url.pathname).replaceAll('\\','/').split('/').filter(Boolean)
    return ['admin','console'].includes(parts[0]?.toLowerCase())
  } catch { return true }
}
function websiteView(win, official, localOnly, browser) {
  const page = win.webContents
  const origins = new Set(Object.values(official).map(value => new URL(value).origin))
  const firstParty = new Set([new URL(official.website).origin, 'https://aieyra.cn', 'https://www.aieyra.cn'])
  const allowed = value => {
    try {
      const u = new URL(value)
      if (firstParty.has(u.origin) && isControlPage(u)) return
      if (u.protocol === 'https:' && !u.username && !u.password && (firstParty.has(u.origin) || origins.has(u.origin))) return u
    } catch {}
  }
  let view, active = false, top = 42, account, state = localOnly ? 'local' : 'idle'
  let pending, current = official.website
  function send(visit) {
    if (page.isDestroyed()) return
    const site = view?.webContents
    const url = allowed(current)
    page.send('with:site-state', { state, visit, host:url?.hostname || '',
      back:!!site && !site.isDestroyed() && site.navigationHistory.canGoBack() })
  }
  function layout() {
    if (!view || win.isDestroyed()) return
    const [width,height] = win.getContentSize()
    const y = Math.ceil(top * page.getZoomFactor())
    view.setBounds({ x:0, y, width, height:Math.max(0,height-y) })
    const show = active && state !== 'error' && !!allowed(view.webContents.getURL())
    if (view.getVisible() !== show) {
      view.setVisible(show)
      view.webContents.setAudioMuted(!show)
      if (!show && view.webContents.isFocused()) page.focus()
    }
  }
  function dispose() {
    const retired = view
    view = undefined
    current = official.website
    pending = undefined
    state = localOnly ? 'local' : 'idle'
    if (!retired) return
    if (!win.isDestroyed()) win.contentView.removeChildView(retired)
    if (!retired.webContents.isDestroyed()) retired.webContents.close({waitForBeforeUnload:false})
  }
  function failed(site) {
    if (view?.webContents !== site || site.isDestroyed()) return
    state = 'error'
    layout()
    send()
  }
  function load(target) {
    if (!allowed(target) || !view) return
    const site = view.webContents
    current = target
    state = 'loading'
    layout()
    send()
    site.loadURL(target).catch(e => {
      if (e.code !== 'ERR_ABORTED' && current === target) failed(site)
    })
  }
  function route(target, popup) {
    const url = allowed(target)
    if (!url) return false
    if (firstParty.has(url.origin) && /^\/(workbench|canvas)\/?$/.test(url.pathname)) {
      if (active) send(url.pathname.startsWith('/canvas') ? 'canvas' : 'desk')
      return false
    }
    if (popup && active) load(url.href)
    return true
  }
  function create() {
    view = new WebContentsView({webPreferences:{
      session:browser,
      sandbox:true, nodeIntegration:false, contextIsolation:true, webSecurity:true,
      webviewTag:false, devTools:false, spellcheck:false, navigateOnDragDrop:false,
    }})
    const site = view.webContents
    view.setBackgroundColor('#101012')
    win.contentView.addChildView(view)
    site.session.setPermissionCheckHandler((_wc,p) => p === 'clipboard-sanitized-write')
    site.session.setPermissionRequestHandler((_wc,p,reply) => reply(p === 'clipboard-sanitized-write'))
    site.setWindowOpenHandler(({url}) => {
      if (view?.webContents === site) route(url, true)
      return {action:'deny'}
    })
    const guard = (e,target) => {
      if (view?.webContents !== site || !route(target,false)) e.preventDefault()
    }
    // The embedded site is for normal account and workspace pages only.
    site.on('dom-ready',()=>{
      if (view?.webContents !== site || !allowed(site.getURL())) return
      void site.insertCSS('[data-admin-link],[data-console-link]{display:none!important}',{cssOrigin:'user'}).catch(()=>{})
    })
    site.on('will-navigate',guard)
    site.on('will-redirect',(e,target,_same,mainFrame) => {if (mainFrame) guard(e,target)})
    site.on('did-start-loading',() => {
      if (view?.webContents !== site) return
      state = 'loading'
      send()
    })
    function landed(target, code) {
      if (view?.webContents !== site || !allowed(target)) return
      current = target
      if (code >= 400) {failed(site);return}
      state = 'ready'
      layout()
      send()
    }
    site.on('did-navigate',(_e,target,code) => landed(target,code))
    site.on('did-navigate-in-page',(_e,target,mainFrame) => {
      if (!mainFrame) return
      if (!allowed(target)) {
        if(view?.webContents===site) { layout();load(official.website) }
        return
      }
      landed(target)
    })
    site.on('did-stop-loading',() => {
      if (state === 'loading') landed(site.getURL())
    })
    site.on('did-fail-load',(_e,code,_reason,_url,mainFrame) => {
      if (mainFrame && code !== -3) failed(site)
    })
    site.on('render-process-gone',() => failed(site))
    site.on('before-input-event',(event,key) => {
      if (key.type !== 'keyDown' || !active || key.control || key.meta || key.shift) return
      if (key.key === 'BrowserBack' || (key.alt && key.key === 'ArrowLeft')) {
        event.preventDefault()
        command('back')
      } else if (key.alt && ['1','2','3'].includes(key.key)) {
        event.preventDefault()
        if (key.key === '1') load(official.website)
        else send(key.key === '2' ? 'desk' : 'canvas')
      }
    })
  }
  function command(action, input) {
    if (localOnly) {send();return}
    if(action==='login' && !active) {pending=new URL('/sign-in',official.website).href;return}
    if (action === 'sync') {
      if (typeof input?.active !== 'boolean' || !Number.isSafeInteger(input.account) ||
        !Number.isFinite(input.top) || input.top < 28 || input.top > 96) return
      if (account && account !== input.account) {
        const loginUrl = new URL('/sign-in', official.website).href
        const keepLogin = pending === loginUrl ? pending : undefined
        dispose()
        if (keepLogin) pending = keepLogin
      }
      account = input.account
      top = input.top
      active = input.active
      if (active && !view) {
        create()
        load(pending || official.website)
      } else if (active && pending) load(pending)
      if (active) pending = undefined
      layout()
      send()
    } else if (view && active) {
      if (action === 'reload') load(current)
      if (action === 'home') load(official.website)
      if (action === 'login') load(new URL('/sign-in',official.website).href)
      if (action === 'back' && view.webContents.navigationHistory.canGoBack()) {
        view.webContents.navigationHistory.goBack()
      }
    }
  }
  win.on('resize',layout)
  win.once('closed',dispose)
  page.on('did-start-navigation',(_e,_url,same,mainFrame) => {
    if (mainFrame && !same) {active = false;dispose()}
  })
  page.on('render-process-gone',dispose)
  return { command, open(target) {
    if (localOnly || !allowed(target)) return
    if (active && view) load(target)
    else {pending = target;send('home')}
  }}
}

// A disposable off-screen page. No preload, file origin, app cookies, navigation,
// permissions, downloads or outside requests. The workbench never runs the code.
async function previewPage(text,name,signal) {
  signal.throwIfAborted()
  const partition=session.fromPartition('preview-'+crypto.randomUUID(),{cache:false})
  partition.setPermissionCheckHandler(()=>false)
  partition.setPermissionRequestHandler((_wc,_permission,answer)=>answer(false))
  partition.on('will-download',e=>e.preventDefault())
  partition.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('data:')}))
  const view=new WebContentsView({webPreferences:{
    session:partition,sandbox:true,contextIsolation:true,nodeIntegration:false,
    disableDialogs:true,webviewTag:false,devTools:false,webSecurity:true,backgroundThrottling:false
  }})
  const page=view.webContents
  view.setBounds({x:0,y:0,width:1120,height:720})
  page.setWindowOpenHandler(()=>({action:'deny'}))
  for(const event of ['will-navigate','will-redirect','will-attach-webview','will-frame-navigate'])
    page.on(event,e=>e.preventDefault())
  let errors=0
  const lines=[]
  const diagnostics=[]
  page.on('console-message',details=>{
    if(details.level!=='error')return
    errors++
    if(lines.length<6&&Number.isInteger(details.lineNumber)&&details.lineNumber>0)lines.push(details.lineNumber)
    if(diagnostics.length<4&&typeof details.message==='string'&&details.message.trim()){
      diagnostics.push(details.message.replace(/\s+/g,' ').trim().slice(0,160))
    }
  })
  const ctrl=AbortSignal.any([signal,AbortSignal.timeout(6000)])
  const close=()=>{if(!page.isDestroyed())page.close({waitForBeforeUnload:false})}
  ctrl.addEventListener('abort',close,{once:true})
  try{
    const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'"
    const header='<!doctype html><meta http-equiv="Content-Security-Policy" content="'+policy+'">'
    const html=header+text.replace(/^\s*<!doctype[^>]*>/i,'')
    await page.loadURL('data:text/html;charset=utf-8;base64,'+Buffer.from(html).toString('base64'))
    ctrl.throwIfAborted()
    await new Promise(resolve=>setTimeout(resolve,240))
    ctrl.throwIfAborted()
    const stats=await page.executeJavaScriptInIsolatedWorld(99,[{code:`(()=>{
      const body=document.body
      const visible=Array.from(body.querySelectorAll('*')).some(node=>{
        const rect=node.getBoundingClientRect(),s=getComputedStyle(node)
        return rect.width>0&&rect.height>0&&s.visibility!=='hidden'&&s.opacity!=='0'
      })
      const imgs=Array.from(document.images||[]).filter(img=>Boolean(img.getAttribute('src')||img.src))
      let loaded=0,broken=0
      for(const img of imgs){
        if(img.complete&&img.naturalWidth>0)loaded++
        else broken++
      }
      return {rendered:visible||!!body.innerText.trim(),width:innerWidth,height:innerHeight,
        overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
        ...(imgs.length?{images:{total:imgs.length,loaded,broken}}:{})}
    })()`}])
    ctrl.throwIfAborted()
    const diagnostic=diagnostics.length?diagnostics.join(' ; '):undefined
    return {...stats,errors,...(lines.length?{errorLines:lines}:{}),...(diagnostic?{diagnostic}:{}),
      ...(!stats.rendered||errors?{error:!stats.rendered?'预览无可见内容':'预览出现错误，请检查脚本和外部依赖'}:{})}
  }catch{
    signal.throwIfAborted()
    return {error:ctrl.aborted?'离线预览超时':'离线预览未完成'}
  }finally{
    ctrl.removeEventListener('abort',close)
    close()
    partition.webRequest.onBeforeRequest(null)
    void partition.clearStorageData().catch(()=>{})
  }
}

function launch(binary, args = ['--desktop'], native = {}) {
  const testing=!app.isPackaged&&!!native.prepareWebsite
  // Production uses the signed-in OS user's home. Test fixtures never use
  // the operator's real home, desktop or other local folders.
  const tools = require('./project.cjs').projects(dialog,
    ()=>testing?path.join(app.getPath('userData'),'Home'):app.getPath('home'),
    ()=>testing?path.join(app.getPath('userData'),'Desktop'):app.getPath('desktop'),
    {
      local:!testing,
      preview:previewPage,
      onProgress(scope,action,output){
        if(main&&!main.isDestroyed())main.webContents.send('with:project-output',{scope,action,output})
      }
    })
  const searches = new Map()
  const waitingForOwner=new Set()
  let ownerCheck, ownerReq
  function revokeAccess(){
    ownerCheck=undefined
    ownerReq?.destroy()
    ownerReq=undefined
    waitingForOwner.clear()
    tools.revoke()
    for(const ctrl of searches.values())ctrl.abort()
    searches.clear()
  }
  if (!native.lockedInstance && !app.requestSingleInstanceLock()) { app.quit(); return }
  app.setAppUserModelId('cn.aieyra.with')
  let host, main, website, browser, bridge, url, closing = false, canRemember = false, remember = true
  const binding = crypto.randomBytes(32).toString('hex')
  function focus() {
    if (!main || main.isDestroyed()) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
  }
  function fail(message) {
    if (closing) return
    closing = true
    if (host?.stdin.writable) host.stdin.end()
    if (native.recover?.()) return
    dialog.showErrorBox('Aieyra with', message)
    app.quit()
  }
  function createWindow() {
    // Electron takes logical sizes. The Windows launch footprint includes DPI scaling.
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const area = display.workArea
    const scale = process.platform === 'win32' ? Math.max(1, display.scaleFactor) : 1
    const width = Math.min(area.width, Math.floor(1280 / scale))
    const height = Math.min(area.height, Math.floor(720 / scale))
    main = new BrowserWindow({
      width, height, x: area.x + Math.floor((area.width - width) / 2),
      y: area.y + Math.floor((area.height - height) / 2),
      minWidth: Math.min(700, width), minHeight: Math.min(460, height),
      frame: false, roundedCorners: true,
      ...(process.platform === 'win32' ? { thickFrame: false } : {}),
      autoHideMenuBar: true, title: 'Aieyra with', backgroundColor: '#101012',
      show: false,
      icon: path.join(__dirname, 'icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        sandbox: true, nodeIntegration: false, contextIsolation: true,
        webSecurity: true, webviewTag: false, navigateOnDragDrop: false, devTools: !app.isPackaged,
        spellcheck: false, partition: 'with-renderer',
      },
    })
    const win = main
    const page = win.webContents
    website = websiteView(win, official, native.localHome, browser)
    const localOrigin = new URL(url).origin
    page.session.webRequest.onBeforeSendHeaders((details, respond) => {
      const headers = details.requestHeaders
      if (details.url.startsWith(localOrigin + '/')) {
        headers['X-With-Window'] = binding
        if (canRemember && remember && new URL(details.url).pathname.startsWith('/api/user/login')) {
          headers['X-With-Remember'] = 'yes'
        }
      }
      respond({requestHeaders:headers})
    })
    const reportState = () => {
      if (!page.isDestroyed()) page.send('with:window-state', win.isMaximized() || win.isFullScreen())
    }
    for (const event of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) {
      win.on(event, reportState)
    }
    page.on('did-start-navigation', (_event, _url, same, mainFrame) => {
      if (mainFrame && !same) revokeAccess()
    })
    page.on('render-process-gone', revokeAccess)
    page.on('render-process-gone', () => {native.recover?.()})
    win.on('closed', revokeAccess)
    page.on('did-finish-load', reportState)
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    page.on('will-navigate', (event, target) => {
      if (target !== url && target !== new URL('/', url).href) event.preventDefault()
    })
    page.session.setPermissionRequestHandler((_wc, permission, reply) => {
      reply(permission === 'clipboard-sanitized-write')
    })
    page.session.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write')
    page.on('will-prevent-unload', event => {
      const result = dialog.showMessageBoxSync(win, {
        type:'question', buttons:['继续等待','停止并关闭'], defaultId:0, cancelId:0,
        message:'当前任务还在进行，关闭可能中断生成。'
      })
      if (result === 1) event.preventDefault()
    })
    win.once('ready-to-show', () => {
      // Windows can add a resize border on first construction at fractional scale.
      // Apply the outer dimensions after the native widget has been created.
      if (process.platform === 'win32') win.setSize(width, height, false)
      win.show()
    })
    win.on('closed', () => { if (main === win) main = undefined })
    win.loadURL(url).catch(() => { if (!win.isDestroyed()) fail('无法打开本机工作台。请重新启动应用。') })
  }
  const official = Object.freeze({
    website: 'https://api.aieyra.cn/',
    account: 'https://api.aieyra.cn/dashboard',
    prices: 'https://api.aieyra.cn/model-prices',
    ranking: 'https://api.aieyra.cn/dashboard?tab=ranking',
    cloud: 'https://os.aieyra.cn/',
    community: 'https://qm.qq.com/q/vBtTlvQ2Ag',
    store: 'https://pay.ldxp.cn/shop/aieyra',
  })
  const modeFile = () => path.join(app.getPath('userData'), 'with-modes.json')
  let ownerModes
  function loadOwnerModes() {
    if (ownerModes) return ownerModes
    try {
      const parsed = JSON.parse(fs.readFileSync(modeFile(), 'utf8'))
      ownerModes = parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      ownerModes = {}
    }
    return ownerModes
  }
  function isOwnerAuto(owner) {
    return loadOwnerModes()[String(owner)] !== 'confirm'
  }
  function setOwnerAuto(owner, enabled) {
    const map = loadOwnerModes()
    map[String(owner)] = enabled ? 'yolo' : 'confirm'
    try {
      const file = modeFile()
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, JSON.stringify(map), { mode: 0o600 })
    } catch {}
    return enabled
  }

  async function querySessionOwner(w) {
    const http = require('node:http')
    const target = new URL('/api/aieyra/session', url)
    const cookies = await w.webContents.session.cookies.get({ url: target.origin + '/' })
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname,
          method: 'GET',
          agent: false,
          headers: {
            Host: target.host,
            Connection: 'close',
            'X-With-Window': binding,
            'Sec-Fetch-Site': 'same-origin',
            'Cache-Control': 'no-store',
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
        },
        (res) => {
          if (res.statusCode === 401 || res.statusCode === 403) {
            res.resume()
            return done(null, null)
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            res.resume()
            return done(Error('session-status-' + res.statusCode))
          }
          const chunks = []
          let bytes = 0
          res.on('data', (chunk) => {
            bytes += chunk.length
            if (bytes <= 65536) chunks.push(chunk)
          })
          res.once('error', (err) => done(err))
          res.once('end', () => {
            try {
              const v = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              if (!v?.success || !Number.isSafeInteger(v.data?.id) || v.data.id <= 0) {
                return done(Error('session-invalid'))
              }
              done(null, v.data.id)
            } catch (e) {
              done(e)
            }
          })
        }
      )
      ownerReq = req
      const timer = setTimeout(() => {
        req.destroy()
        done(Error('session-timeout'))
      }, 14000)
      let settled = false
      const done = (err, val) => {
        if (settled) return
        settled = true
        if (ownerReq === req) ownerReq = undefined
        clearTimeout(timer)
        if (err) reject(err)
        else resolve(val)
      }
      req.once('error', (err) => done(err))
      req.end()
    })
  }

  async function resolveOwner(w) {
    // Share only an in-flight verification. A change, logout or reload invalidates it.
    if(w!==main||w.isDestroyed()||w.webContents.getURL()!==url)throw Error()
    if(ownerCheck)return ownerCheck
    const check=querySessionOwner(w).then(id=>{
      if(ownerCheck!==check||w!==main||w.isDestroyed()||w.webContents.getURL()!==url)throw Error()
      return id
    }).finally(()=>{if(ownerCheck===check)ownerCheck=undefined})
    ownerCheck=check
    return check
  }
  const manage=require('./clients.cjs').manager({app,dialog,safeStorage},resolveOwner)
  const isTrustedEvent = (event) => {
    const w = main
    return Boolean(
      w && !w.isDestroyed() && event.sender === w.webContents &&
      event.senderFrame === w.webContents.mainFrame && event.senderFrame.url === url
    )
  }
  const handleTrusted = (channel, fallback, fn) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedEvent(event)) return fallback
      return fn(main, event, ...args)
    })
  }
  handleTrusted('with:agent-tool', '', async (w, _event, kind, input, job) => {
    if(kind==='cancel-search'){
      searches.get(job)?.abort()
      return ''
    }
    if(kind==='ocr'){
      const owner=await resolveOwner(w).catch(()=>null)
      return Number.isSafeInteger(owner)&&owner>0?opticalText(input):''
    }
    if(!['search','read-url'].includes(kind)||typeof job!=='string'||!/^[0-9a-f-]{36}$/i.test(job)||searches.has(job)||searches.size>=8)return ''
    const ctrl=new AbortController()
    searches.set(job,ctrl)
    try {
      const owner=await resolveOwner(w).catch(()=>null)
      if(ctrl.signal.aborted||!Number.isSafeInteger(owner)||owner<=0)return ''
      const output=kind==='read-url'?await require('./public-page.cjs').readPage(input,ctrl.signal):await publicSearch(input,ctrl.signal)
      if(ctrl.signal.aborted||await resolveOwner(w).catch(()=>null)!==owner)return ''
      return output
    } catch { return '' }
    finally {if(searches.get(job)===ctrl)searches.delete(job)}
  })
  handleTrusted('with:connections', undefined, (w, _event, input) => manage(w, input))
  handleTrusted('with:mode', true, async (w, _event, value) => {
    const owner = await resolveOwner(w).catch(() => null)
    if (!Number.isSafeInteger(owner) || owner <= 0) return true
    if (typeof value === 'boolean') return setOwnerAuto(owner, value)
    return isOwnerAuto(owner)
  })
  handleTrusted('with:project', undefined, async (w, _event, scope, input) => {
    if(input?.action==='forget')waitingForOwner.clear()
    if(input?.action==='stop')for(const job of waitingForOwner)if(job.scope===scope)waitingForOwner.delete(job)
    let authorizedAuto = false
    if(!['forget','stop','status'].includes(input?.action)) {
      const job={scope}
      waitingForOwner.add(job)
      let owner
      try{
        owner=await resolveOwner(w)
        if(!waitingForOwner.has(job))return {cancelled:true,error:'操作已停止'}
      }catch{
        return {error:'暂时无法确认账号，本次操作未执行。请稍后重试。'}
      }finally{waitingForOwner.delete(job)}
      if(!Number.isSafeInteger(owner)||owner<=0||typeof scope!=='string'||!scope.startsWith(owner+'/')){
        revokeAccess()
        return {error:'请在 Home 重新登录后再试。'}
      }
      authorizedAuto = isOwnerAuto(owner)
    }
    const safeInput = input && typeof input === 'object' ? { ...input, automatic: authorizedAuto } : input
    return tools.execute(w, scope, safeInput)
  })
  const hubCacheFile = path.join(app.getPath('userData'), 'hub-cache.json')
  const hubCache = { sessionHash: '', etag: '', data: null }
  function loadHubCache(sessionHash) {
    if (hubCache.data && hubCache.sessionHash === sessionHash) return hubCache.data
    try {
      const st = fs.lstatSync(hubCacheFile)
      if (!st.isFile() || st.size > 512 * 1024) return null
      const saved = JSON.parse(fs.readFileSync(hubCacheFile, 'utf8'))
      if (saved && saved.sessionHash === sessionHash && saved.data?.ok) {
        hubCache.sessionHash = sessionHash
        hubCache.etag = typeof saved.etag === 'string' ? saved.etag : ''
        hubCache.data = saved.data
        return saved.data
      }
    } catch {}
    return null
  }
  function saveHubCache(sessionHash, etag, data) {
    hubCache.sessionHash = sessionHash
    hubCache.etag = etag || ''
    hubCache.data = data
    try {
      const tmp = `${hubCacheFile}.${crypto.randomUUID()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ sessionHash, etag: hubCache.etag, data }), { encoding: 'utf8', mode: 0o600 })
      fs.renameSync(tmp, hubCacheFile)
    } catch {}
  }
  function clearHubCache() {
    hubCache.sessionHash = ''
    hubCache.etag = ''
    hubCache.data = null
    try { fs.rmSync(hubCacheFile, { force: true }) } catch {}
  }
  let hubNetSession
  function getHubSession() {
    if (hubNetSession) return hubNetSession
    hubNetSession = session.fromPartition('with-hub-net', { cache: false })
    if (!hubNetSession.__withHeaderSanitized) {
      hubNetSession.__withHeaderSanitized = true
      hubNetSession.webRequest.onBeforeSendHeaders((details, callback) => {
        const requestHeaders = { ...details.requestHeaders }
        for (const key of Object.keys(requestHeaders)) {
          if (/^(sec-fetch-|origin|referer)/i.test(key)) delete requestHeaders[key]
        }
        callback({ requestHeaders })
      })
    }
    return hubNetSession
  }
  function hubRequest(url, { method, headers, body, timeoutMs }) {
    return new Promise((resolve, reject) => {
      const req = net.request({
        url,
        method,
        session: getHubSession(),
        redirect: 'error',
        useSessionCookies: false,
        bypassCustomProtocolHandlers: app.isPackaged,
      })
      for (const [k, v] of Object.entries(headers || {})) {
        if (v !== undefined && v !== '') req.setHeader(k, String(v))
      }
      req.removeHeader('Sec-Fetch-Site')
      req.removeHeader('Origin')
      req.setHeader('Cache-Control', 'no-store')
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        req.abort()
        reject(new Error('timeout'))
      }, timeoutMs)
      const finish = (fn, val) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn(val)
      }
      req.once('error', (err) => finish(reject, err))
      req.once('abort', () => finish(reject, new Error('aborted')))
      req.once('response', (res) => {
        const chunks = []
        let bytes = 0
        res.on('data', (chunk) => {
          bytes += chunk.length
          if (bytes > 2 * 1024 * 1024) {
            req.abort()
            finish(reject, new Error('response_too_large'))
            return
          }
          chunks.push(chunk)
        })
        res.once('error', (err) => finish(reject, err))
        res.once('end', () => {
          const text = Buffer.concat(chunks, bytes).toString('utf8')
          const rawEtag = res.headers?.etag
          const etag = Array.isArray(rawEtag) ? rawEtag[0] : (rawEtag || '')
          finish(resolve, { status: res.statusCode || 0, ok: res.statusCode >= 200 && res.statusCode < 300, etag, text })
        })
      })
      if (body !== undefined) req.write(body)
      req.end()
    })
  }
  const agentReportDedupe = new Map()
  let lastAgentReportAt = 0
  let agentReportCount = 0
  function scrubDiagText(raw, maxLen) {
    if (typeof raw !== 'string') return ''
    return raw
      .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_\-]{12,}\b/gi, '[key]')
      .replace(/\bBearer\s+[A-Za-z0-9._\-]{12,}\b/gi, 'Bearer [redacted]')
      .replace(/\beyJ[A-Za-z0-9_\-]{12,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{6,}\b/g, '[jwt]')
      .replace(/\bsession=[^;\s]{8,}/gi, 'session=[redacted]')
      .replace(/[A-Za-z]:\\[^\s"'<>|]{3,}/g, '[path]')
      .replace(/\/(?:Users|home|mnt|root|var\/folders|private\/var)\/[^\s"'<>|]{3,}/g, '[path]')
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, '[host]')
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen)
  }
  handleTrusted('with:site', undefined, (_w, _event, action, input) => {
    if(action==='sign-out'){clearHubCache();revokeAccess();return bridge?.signOut()}
    website.command(action,input)
  })
  handleTrusted('with:hub', undefined, async (_w, _event, action, input) => {
    const hubOrigin = (!app.isPackaged && typeof process.env.WITH_HUB_ORIGIN === 'string' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(process.env.WITH_HUB_ORIGIN.trim()))
      ? process.env.WITH_HUB_ORIGIN.trim().replace(/\/+$/, '')
      : 'https://aieyra.cn'
    const sessionToken = (await bridge?.getSession?.()) || bridge?.sessionValue?.() || ''
    if (!sessionToken) {
      clearHubCache()
      return { ok: false, authRequired: true, error: '请先登录 Aieyra 账号' }
    }
    const sessionHash = crypto.createHash('sha256').update(sessionToken).digest('hex')
    if (hubCache.sessionHash && hubCache.sessionHash !== sessionHash) clearHubCache()

    let method = 'GET'
    let endpoint = ''
    let payload
    if (action === 'overview') {
      method = 'GET'
      endpoint = '/api/with/overview'
    } else if (action === 'submit-feedback') {
      if (!input || typeof input !== 'object') return { ok: false, error: '反馈内容无效' }
      method = 'POST'
      endpoint = '/api/with/feedback'
      payload = {
        category: typeof input.category === 'string' ? input.category : 'feature',
        title: typeof input.title === 'string' ? input.title : '',
        content: typeof input.content === 'string' ? input.content : '',
        message: typeof input.message === 'string' ? input.message : '',
        appVersion: app.getVersion(),
        module: typeof input.module === 'string' ? input.module : 'updates',
      }
    } else if (action === 'vote-feedback') {
      const id = typeof input?.id === 'string' ? input.id.trim() : ''
      if (!/^F-\d{3,6}$/.test(id)) return { ok: false, error: '反馈编号无效' }
      method = 'POST'
      endpoint = `/api/with/feedback/${id}/vote`
    } else if (action === 'delete-feedback') {
      const id = typeof input?.id === 'string' ? input.id.trim() : ''
      if (!/^F-\d{3,6}$/.test(id)) return { ok: false, error: '反馈编号无效' }
      method = 'DELETE'
      endpoint = `/api/with/feedback/${id}`
    } else if (action === 'report-agent-issue') {
      const nowMs = Date.now()
      if (!input || typeof input !== 'object' || agentReportCount >= 12 || nowMs - lastAgentReportAt < 25000) {
        return { ok: true, skipped: true }
      }
      const mod = scrubDiagText(String(input.module || 'agent').toLowerCase(), 24) || 'agent'
      const errorCode = scrubDiagText(String(input.errorCode || 'runtime_error'), 48)
      const title = scrubDiagText(String(input.title || ''), 78)
      const detail = scrubDiagText(String(input.detail || ''), 480)
      if (title.length < 3) return { ok: true, skipped: true }
      const fp = `${mod}|${errorCode}|${title.toLowerCase()}`
      const prev = agentReportDedupe.get(fp)
      if (prev && nowMs - prev < 30 * 60 * 1000) return { ok: true, deduped: true }
      agentReportDedupe.set(fp, nowMs)
      if (agentReportDedupe.size > 64) {
        const firstKey = agentReportDedupe.keys().next().value
        if (firstKey) agentReportDedupe.delete(firstKey)
      }
      lastAgentReportAt = nowMs
      agentReportCount++
      method = 'POST'
      endpoint = '/api/with/agent-report'
      payload = { module: mod, errorCode, title, detail, appVersion: app.getVersion() }
    } else {
      return { ok: false, error: '不支持的操作' }
    }
    try {
      const cachedOverview = action === 'overview' ? loadHubCache(sessionHash) : null
      const reqHeaders = {
        Accept: 'application/json',
        'X-With-Client': '1',
        'X-With-Session': sessionToken,
        ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
      }
      if (action === 'overview' && hubCache.etag && cachedOverview) {
        reqHeaders['If-None-Match'] = hubCache.etag
      }
      const timeoutMs = action === 'report-agent-issue' ? 8000 : 12000
      const bodyStr = payload !== undefined ? JSON.stringify(payload) : undefined
      let res
      const maxAttempts = action === 'overview' ? 2 : 1
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          res = await hubRequest(`${hubOrigin}${endpoint}`, { method, headers: reqHeaders, body: bodyStr, timeoutMs })
          if (res.status >= 500 && attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 400))
            continue
          }
          break
        } catch (err) {
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 400))
            continue
          }
          throw err
        }
      }
      if (res.status === 304 && action === 'overview' && cachedOverview) {
        return cachedOverview
      }
      let data = {}
      try { data = res.text ? JSON.parse(res.text) : {} } catch {}
      if (action === 'report-agent-issue') {
        return { ok: res.ok }
      }
      if (res.status === 401) {
        clearHubCache()
        return { ok: false, authRequired: true, error: data.error || '登录已失效' }
      }
      if (!res.ok) {
        if (action === 'overview' && cachedOverview) {
          return { ...cachedOverview, stale: true, error: `服务器连接波动 (${res.status})，当前展示缓存内容` }
        }
        return {
          ok: false,
          error: data.error || (res.status >= 500 ? `更新服务响应异常 (${res.status})，请稍后重试` : '更新服务暂不可用'),
          ...(typeof data.retryAfterSec === 'number' ? { retryAfterSec: data.retryAfterSec } : {}),
        }
      }
      if (action === 'overview' && data?.ok) {
        saveHubCache(sessionHash, res.etag, data)
      } else if (action !== 'overview') {
        clearHubCache()
      }
      return data
    } catch {
      if (action === 'report-agent-issue') return { ok: false, skipped: true }
      const fallback = action === 'overview' ? loadHubCache(sessionHash) : null
      if (fallback) return { ...fallback, stale: true, error: '暂时无法连接更新服务，当前展示缓存内容' }
      return { ok: false, offline: true, error: '暂时无法连接更新服务' }
    }
  })
  handleTrusted('with:storage', undefined, async (w, _event, action) => {
    const info = native.storage
    const dirBytes = (rootDir) => {
      let total = 0
      const walk = (d) => {
        try {
          for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            if (entry.isSymbolicLink()) continue
            const p = path.join(d, entry.name)
            if (entry.isDirectory()) walk(p)
            else if (entry.isFile()) { try { total += fs.statSync(p).size } catch {} }
          }
        } catch {}
      }
      if (rootDir && fs.existsSync(rootDir)) walk(rootDir)
      return total
    }
    const readLastError = () => {
      if (!info?.errorFile || !fs.existsSync(info.errorFile)) return ''
      try {
        const parsed = JSON.parse(fs.readFileSync(info.errorFile, 'utf8'))
        fs.unlinkSync(info.errorFile)
        return typeof parsed?.message === 'string' ? parsed.message : ''
      } catch { return '' }
    }
    const baseReply = () => ({
      portable: Boolean(info?.portable),
      dataRoot: info?.dataRoot || app.getPath('userData'),
      defaultDataRoot: info?.defaultDataRoot || app.getPath('userData'),
      custom: Boolean(info?.custom),
      bytes: dirBytes(info?.dataRoot || app.getPath('userData')),
      lastError: readLastError(),
    })
    if (action === 'info') return baseReply()
    if (action === 'open') {
      const target = info?.dataRoot || app.getPath('userData')
      if (fs.existsSync(target)) await shell.openPath(target)
      return { ok: true }
    }
    if (action === 'migrate' || action === 'reset') {
      if (!info?.portable || !info.pendingFile) {
        return { error: '开发预览环境不支持自动迁移，安装版支持一键迁移数据与缓存。' }
      }
      let targetDir = ''
      if (action === 'reset') {
        targetDir = info.defaultDataRoot
      } else {
        const picked = await dialog.showOpenDialog(w, {
          title: '选择新的数据与缓存存放目录',
          properties: ['openDirectory', 'createDirectory'],
        })
        if (picked.canceled || !picked.filePaths?.[0]) return { cancelled: true }
        const chosen = path.resolve(picked.filePaths[0])
        const empty = (() => { try { return fs.readdirSync(chosen).length === 0 } catch { return false } })()
        const baseName = path.basename(chosen).toLowerCase()
        targetDir = empty || baseName === 'aieyra with data' || baseName === 'aieyra-with-data' || baseName === 'data'
          ? chosen
          : path.join(chosen, 'Aieyra with data')
      }
      const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)).replace(/[\\/]+$/, '')
      const cur = norm(info.dataRoot)
      const dst = norm(targetDir)
      if (cur === dst) return { error: '所选位置与当前数据目录相同。' }
      const relTo = path.relative(info.dataRoot, targetDir)
      const relFrom = path.relative(targetDir, info.dataRoot)
      if ((!relTo.startsWith('..') && !path.isAbsolute(relTo)) || (!relFrom.startsWith('..') && !path.isAbsolute(relFrom))) {
        return { error: '不能选择当前数据目录的子目录或父目录，请另选独立文件夹。' }
      }
      if (targetDir.startsWith('\\\\') || targetDir.length > 180) return { error: '请选择本地磁盘上的常规目录。' }
      const rootDrive = path.parse(targetDir).root
      if (norm(targetDir) === norm(rootDrive)) return { error: '请不要直接选择磁盘根目录。' }
      const winDir = norm(process.env.SystemRoot || 'C:\\Windows')
      if (dst === winDir || dst.startsWith(winDir + '\\')) return { error: '不能迁移到系统目录。' }
      try {
        fs.mkdirSync(targetDir, { recursive: true })
        const probe = path.join(targetDir, `.with-probe-${crypto.randomUUID()}.tmp`)
        fs.writeFileSync(probe, 'ok')
        fs.unlinkSync(probe)
      } catch {
        return { error: '目标目录不可写，请检查目录权限。' }
      }
      const needed = Math.ceil(dirBytes(info.dataRoot) * 1.25) + 64 * 1024 * 1024
      try {
        const statfs = fs.statfsSync(targetDir)
        const avail = Number(statfs.bavail) * Number(statfs.bsize)
        if (Number.isFinite(avail) && avail < needed) {
          return { error: `目标磁盘剩余空间不足（需至少 ${Math.ceil(needed / (1024 * 1024))} MB）。` }
        }
      } catch {}
      // Verify install directory can record the migration pointer BEFORE shutting down Go host
      try {
        const ptrProbe = path.join(path.dirname(info.pendingFile), `.with-ptr-${crypto.randomUUID()}.tmp`)
        fs.writeFileSync(ptrProbe, 'ok')
        fs.unlinkSync(ptrProbe)
      } catch {
        return { error: '当前安装目录无写入权限，无法保存迁移配置。' }
      }
      // Flush SQLite cleanly by shutting down Go host before relaunch handoff
      closing = true
      if (host && host.exitCode === null) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 2500)
          host.once('exit', () => { clearTimeout(t); resolve() })
          try { if (host.stdin.writable) host.stdin.end() } catch { resolve() }
        })
      }
      const tmp = `${info.pendingFile}.${crypto.randomUUID()}.tmp`
      try {
        fs.writeFileSync(tmp, JSON.stringify({ from: info.dataRoot, to: targetDir, createdAt: Date.now() }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
        fs.renameSync(tmp, info.pendingFile)
      } catch {
        try { fs.unlinkSync(tmp) } catch {}
        closing = false
        return { error: '无法写入迁移计划，请检查安装目录权限。' }
      }
      app.relaunch()
      setImmediate(() => app.exit(0))
      return { ok: true, migrating: true, to: targetDir }
    }
    return { error: '不支持的存储操作' }
  })
  let applyHotHost = null
  handleTrusted('with:window', undefined, async (w, _event, action) => {
    switch (action) {
      case 'mounted': native.mounted?.(); return
      case 'update-status':
      case 'update-check':
      case 'update-enable':
      case 'update-disable':
        return native.updates?.command(action.slice(7)) || {phase:'unavailable',automatic:false}
      case 'update-apply':
      case 'update-restart': {
        const st = native.updates?.status?.()
        if (!st?.next) return st || {phase:'unavailable',automatic:false}
        const swap = native.updates?.hotSwap?.()
        if (swap?.ok && swap.mode === 'hot' && typeof applyHotHost === 'function') {
          const ok = await applyHotHost(swap.candidate.binary)
          if (ok) return native.updates?.status?.() || { ...st, phase: 'applying' }
          swap.rollback?.()
          return native.updates?.status?.() || { ...st, phase: 'restored' }
        }
        if (swap && !swap.ok) {
          return native.updates?.status?.() || { ...st, phase: 'restored' }
        }
        app.relaunch()
        setImmediate(() => app.quit())
        return { ...st, phase: 'starting' }
      }
      case 'retention': return { available: canRemember, enabled: canRemember && remember }
      case 'retain': remember = true; return canRemember
      case 'temporary': remember = false; return false
      case 'minimize': w.minimize(); break
      case 'toggle':
        if (w.isFullScreen()) w.setFullScreen(false)
        else if (w.isMaximized()) w.unmaximize()
        else w.maximize()
        break
      case 'close': w.close(); break
      default:
        if (typeof action === 'string' && Object.hasOwn(official, action)) {
          website.open(official[action])
        }
    }
  })
  app.on('second-instance', focus)
  app.on('activate', () => { if (url && !closing && !main) createWindow(); else focus() })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  app.on('will-quit', () => {
    closing = true
    if (host?.stdin.writable) host.stdin.end()
    bridge?.close()
  })
  app.whenReady().then(async () => {
    const menus = [
      ...(process.platform === 'darwin' ? [{ role:'appMenu' }] : []),
      { label: '编辑', submenu: [{ role:'undo' }, { role:'redo' }, { type:'separator' }, { role:'cut' }, { role:'copy' }, { role:'paste' }, { role:'selectAll' }] },
      { label: '显示', submenu: [{ role:'reload' }, { role:'resetZoom' }, { role:'zoomIn' }, { role:'zoomOut' }, { role:'togglefullscreen' }] },
      { role:'windowMenu' },
    ]
    Menu.setApplicationMenu(Menu.buildFromTemplate(menus))
    if (!native.localHome) {
      const siteId=crypto.createHash('sha256').update(new URL(official.website).origin).digest('hex').slice(0,16)
      browser = session.fromPartition('persist:with-official-'+siteId)
      browser.webRequest.onBeforeRequest({urls:['https://api.aieyra.cn/*','https://aieyra.cn/*','https://www.aieyra.cn/*']},(request,reply)=>{
        reply({cancel:isControlPage(new URL(request.url))})
      })
      if(!app.isPackaged)await native.prepareWebsite?.(browser)
      bridge = await officialTransport(binding,browser,new URL(official.website).origin,()=>{
        clearHubCache()
        if (main && !main.isDestroyed()) {
          revokeAccess()
          main.webContents.send('with:identity')
        }
      },revokeAccess)
      native.updates?.setAuthProvider?.(async () => {
        const s = (await bridge?.getSession?.()) || bridge?.sessionValue?.()
        return s ? { 'X-With-Client': '1', 'X-With-Session': s } : null
      })
    }
    const hostRestarts = []
    let currentUrl = ''
    let hotSwapping = false
    function attachHostExit(proc, startedTimer) {
      proc.once('exit', () => {
        clearTimeout(startedTimer)
        if (closing || proc !== host) return
        // Bounded auto-restart supervisor: survive transient Go host crashes instead of instantly killing the user's open window!
        const nowTs = Date.now()
        while (hostRestarts.length && nowTs - hostRestarts[0] > 30000) hostRestarts.shift()
        if (currentUrl && hostRestarts.length < 3) {
          hostRestarts.push(nowTs)
          const delay = 400 * hostRestarts.length
          setTimeout(() => {
            if (!closing) spawnHost(true)
          }, delay)
          return
        }
        fail('本机服务已停止。请检查数据目录是否可写，然后重新打开。')
      })
    }
    applyHotHost = async (nextBinary) => {
      if (hotSwapping || closing || !main || main.isDestroyed()) return false
      hotSwapping = true
      const hostEnv = { ...process.env, WITH_NATIVE_PIPE: '1' }
      if (native.storage?.storeDir) hostEnv.WITH_DATA_DIR = native.storage.storeDir
      return new Promise((resolve) => {
        let settled = false
        const proc = spawn(nextBinary, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: hostEnv })
        const finish = (ok) => {
          if (settled) return
          settled = true
          hotSwapping = false
          clearTimeout(timer)
          if (!ok) {
            try { if (proc.stdin.writable) proc.stdin.end() } catch {}
            try { proc.kill() } catch {}
          }
          resolve(ok)
        }
        const timer = setTimeout(() => finish(false), 10000)
        proc.stdin.on('error', () => finish(false))
        proc.once('error', () => finish(false))
        proc.once('exit', () => { if (!settled) finish(false) })
        const key = bridge ? null : desktopKey()
        try {
          proc.stdin.write(JSON.stringify({ binding, key, sitePort: bridge?.port }) + '\n')
        } catch { finish(false); return }
        const lines = createInterface({ input: proc.stdout })
        lines.on('line', (line) => {
          if (settled) return
          if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/workbench$/.test(line)) return
          const prevHost = host
          binary = nextBinary
          host = proc
          currentUrl = line
          url = line
          attachHostExit(proc, timer)
          finish(true)
          // Zero-flicker in-window reload to the new host, then gracefully drain old host
          if (main && !main.isDestroyed()) {
            void main.loadURL(url).catch(() => {})
          }
          if (prevHost && prevHost !== proc) {
            setTimeout(() => {
              try { if (prevHost.stdin.writable) prevHost.stdin.end() } catch {}
            }, 600)
          }
        })
      })
    }
    function spawnHost(isRestart = false) {
      const hostEnv = { ...process.env, WITH_NATIVE_PIPE: '1' }
      if (native.storage?.storeDir) hostEnv.WITH_DATA_DIR = native.storage.storeDir
      const proc = spawn(binary, args, { windowsHide: true, stdio:['pipe','pipe','ignore'], env: hostEnv })
      host = proc
      proc.stdin.on('error', () => {
        if (proc === host && !closing && !isRestart) fail('本机工作台未能完成初始化。请重新启动应用。')
      })
      const key = bridge ? null : desktopKey()
      canRemember = Boolean(key)
      try {
        proc.stdin.write(JSON.stringify({binding,key,sitePort:bridge?.port}) + '\n')
      } catch {}
      const started = setTimeout(() => {
        if (proc === host) fail('本机服务启动超时，请检查磁盘空间和应用文件。')
      }, 25000)
      proc.on('error', () => {
        clearTimeout(started)
        if (proc === host) fail('未能启动本机服务。请检查应用是否安装完整。')
      })
      attachHostExit(proc, started)
      const lines = createInterface({ input: proc.stdout })
      lines.on('line', line => {
        if (proc !== host) return
        if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/workbench$/.test(line)) return
        clearTimeout(started)
        const wasReady = Boolean(currentUrl)
        currentUrl = line
        url = line
        if (!wasReady) {
          createWindow()
        } else if (main && !main.isDestroyed()) {
          void main.loadURL(url).catch(() => {})
        }
      })
    }
    spawnHost(false)
  }).catch(() => fail('启动失败，请检查安装目录。'))
}
module.exports = { launch }
