import {Hints} from './hints'
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ArrowUp, X} from 'lucide-react'
import {PortalError} from '@/features/home/portal-api'
import {containsCredential} from '@/features/workbench/intents'
import {local} from '@/features/workbench/local'
import {getActiveConnection} from '@/features/workbench/provider'
import {forgetLibrary,startWithDraft} from './library'
import {Titlebar,openPublic,type View,type SiteState} from './titlebar'
import {FrameContext,isWorkspaceControls,type WorkspaceControls,type AgentControls} from './frame'
import {ErrorBoundary} from './error-boundary'
import {SignIn,who,type Identity} from './sign-in'
import {UpdateHub} from './update-hub'

const safeSessionGet = (k: string) => { try { return sessionStorage.getItem(k) } catch { return null } }
const safeSessionDel = (k: string) => { try { sessionStorage.removeItem(k) } catch {} }
const safeLocalGet = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }

type Editor = typeof import('@/features/workbench/editor').Workbench
const mount=document.getElementById('studio')!
mount.id='with-client'
document.documentElement.classList.add('with-desktop')
if(!window.withDesktop)document.documentElement.classList.add('with-web')
document.title='Aieyra with'

function Guest({login}:{login:()=>void}){
  return <main className="with-guest" aria-label="登录入口">
    <section className="with-guest-gate">
      <img src="/static/media/aieyra-seal.018e8f7ec8c3.webp" alt="" className="with-guest-seal" draggable="false"/>
      <h2>登录 Aieyra 开始使用</h2>
      <p>登录后开放 Agent、Workspace、自定义模型与实时更新</p>
      <button className="with-guest-btn" type="button" onClick={login}>
        <span>登录</span>
        <ArrowUp/>
      </button>
    </section>
  </main>
}
function Client(){
  useEffect(()=>{void window.withDesktop?.mounted?.()},[])
  const [page,pick]=useState<View>('home')
  const home=page==='home'
  const [site,showSite]=useState<SiteState>({state:window.withDesktop?.site?'idle':'local'})
  const [canvasUser,mountCanvas]=useState<number>()
  const canvas=useRef<HTMLIFrameElement>(null)
  const poolRef=useRef<{user:number;connections:unknown[];models:{chat:unknown[];image:unknown[]}}|null>(null)
  const [workspace,setWorkspace]=useState<WorkspaceControls>()
  const [agent,setAgent]=useState<AgentControls>()
  const [auth,form]=useState(false)
  const [checking,check]=useState(true)
  const [user,setUser]=useState<number>()
  useEffect(()=>{setWorkspace(undefined)},[user])
  const [Editor,edit]=useState<Editor>()
  const [message,notify]=useState(()=>safeSessionGet('with.logoutNotice')||'')
  useEffect(()=>{safeSessionDel('with.logoutNotice')},[])
  const [failed,fail]=useState(false)
  const reconnecting='暂时无法确认登录状态，正在自动重试。'
  const [draft,type]=useState('')
  const [round,retry]=useState(0)
  const frame=useRef<HTMLIFrameElement>(null)
  const destination=useRef(false)
  const wantsWorkspace=useRef(false)
  const webLogin=useRef(false)
  const webAuth=site.state!=='local' && !!window.withDesktop?.site
  const queued=useRef(false)
  const pending=useRef('')
  const sequence=useRef(0)
  const active=useRef(0)
  const updates=useRef<BroadcastChannel|null>(null)
  const leave=useCallback(()=>{
    ++sequence.current
    active.current=0
    wantsWorkspace.current=false
    webLogin.current=false
    pending.current=''
    safeSessionDel('with.page')
    safeSessionDel('with.canvasUser')
    safeSessionDel('aieyra.studio.drafts')
    mountCanvas(undefined)
    forgetLibrary()
    setUser(undefined);edit(undefined);type('');pending.current=''
    check(false);form(false);fail(false)
  },[])
  const expired=useCallback(()=>{
    leave()
    pick('home')
    notify('')
  },[leave])

  const enter=useCallback(async (id:Identity,n:number,fromForm:boolean,remember=false)=>{
    if(n!==sequence.current)return
    if(active.current===id.id){check(false);fail(false);notify('');return}
    if(active.current){mountCanvas(undefined);pick('home');forgetLibrary();active.current=0;setUser(undefined);edit(undefined)}
    try {
      const [{Workbench}]=await Promise.all([import('@/features/workbench/editor'),local!.prepare(id.id)])
      if(n!==sequence.current)return
      if(fromForm && pending.current && !containsCredential(pending.current)) startWithDraft(id.id,pending.current)
      pending.current=''
      active.current=id.id
      setUser(id.id);edit(()=>Workbench);form(false);fail(false);type('')
      if(fromForm&&wantsWorkspace.current){
        mountCanvas(id.id)
        pick('canvas')
      }else if(fromForm)pick(destination.current?'desk':'home')
      else if(safeSessionGet('with.page')==='canvas' && safeSessionGet('with.canvasUser')===String(id.id)){
        mountCanvas(id.id)
        pick('canvas')
      }else if(safeSessionGet('with.page')==='updates' && window.withDesktop?.hub){
        pick('updates')
      }else if(safeSessionGet('with.page')==='desk')pick('desk')
      notify(remember && !id.kept ? '本次已登录，但无法保留登录状态。下次启动请重新登录。':'')
    }catch{
      if(n!==sequence.current)return
      form(false);fail(true);pick('home')
      notify('账号已验证，工作台加载失败。请检查本机存储后重试。')
    }finally{if(n===sequence.current)check(false)}
  },[])
  useEffect(()=>{
    const ctrl=new AbortController()
    const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('aieyra.portal.session'):null
    updates.current=channel
    let last=0,failures=0
    let request:AbortController|undefined
    let retryTimer:number|undefined
    const restore=async(force=false,changed=false)=>{
      if(ctrl.signal.aborted||(!force&&Date.now()-last<30000))return
      // Poll, focus and reconnect share one check. Cookie changes supersede it.
      if(request&&!changed)return
      request?.abort()
      clearTimeout(retryTimer)
      last=Date.now()
      const checkRequest=new AbortController()
      request=checkRequest
      const n=++sequence.current
      try{
        const result=await who(AbortSignal.any([ctrl.signal,checkRequest.signal]))
        failures=0
        if(n===sequence.current){
          if(active.current && active.current!==result.id){
            leave()
            pick('home')
            await enter(result,++sequence.current,false)
          }else await enter(result,n,webLogin.current)
          webLogin.current=false
        }
      }catch(error){
        if(n!==sequence.current||ctrl.signal.aborted)return
        if(error instanceof PortalError && (error.status===401||error.status===403)){
          failures=0
          if(active.current)expired()
          else {check(false);fail(false);notify(message=>message===reconnecting?'':message)}
        }else{
          // Never keep a previous account visible after a real identity change.
          if(changed&&active.current)expired()
          if(!active.current){
            check(false);fail(true)
            notify(reconnecting)
          }
          const delay=[2000,5000,12000,30000][Math.min(failures++,3)]
          retryTimer=window.setTimeout(()=>void restore(true),delay)
        }
      }finally{
        if(request===checkRequest)request=undefined
      }
    }
    channel?.addEventListener('message',()=>void restore(true,true))
    window.addEventListener('online',()=>void restore(true),{signal:ctrl.signal})
    document.addEventListener('visibilitychange',()=>{if(!document.hidden && active.current)void restore()},{signal:ctrl.signal})
    window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()},{signal:ctrl.signal})
    const stop=webAuth ? window.withDesktop?.observeIdentity?.(()=>void restore(true,true)) : undefined
    const poll=webAuth ? window.setInterval(()=>{if(active.current||webLogin.current)void restore(true)},30000) : undefined
    if(webAuth)window.addEventListener('focus',()=>void restore(),{signal:ctrl.signal})
    void restore(true)
    return ()=>{++sequence.current;ctrl.abort();channel?.close();stop?.();clearInterval(poll);clearTimeout(retryTimer)}
  },[round,expired,enter,leave,webAuth])
  useEffect(()=>{
    if(checking||!queued.current)return
    queued.current=false
    if(!user){notify('');pick('home');if(webAuth){webLogin.current=true;void window.withDesktop?.site?.('login')}else form(true)}
    else if(wantsWorkspace.current){mountCanvas(user);pick('canvas')}
  },[checking,user])
  function login(){beginLogin(false)}
  function beginLogin(workspace:boolean,desk=!home){
    if(user)return
    wantsWorkspace.current=workspace
    if(checking){queued.current=true;destination.current=desk;pending.current=draft;return}
    destination.current=desk
    pending.current=draft
    notify('');pick('home')
    if(webAuth){webLogin.current=true;void window.withDesktop?.site?.('login')}
    else form(true)
  }
  function visit(next:View) {
    if(auth && document.querySelector('.with-auth fieldset[disabled]'))return
    if(!user && next!=='home'){
      if(auth){
        if(next==='canvas')wantsWorkspace.current=true
        return
      }
      beginLogin(next==='canvas',next==='desk')
      return
    }
    if(next==='canvas' && user){
      mountCanvas(user)
    }
    queued.current=false
    if(webAuth&&!user){webLogin.current=false;pending.current=""}
    if(auth)form(false)
    pick(next)
  }
  const visitRef=useRef(visit)
  visitRef.current=visit
  // A native child view sits above the renderer. Hide it while the local
  // account menu or sign-in layer needs focus, keeping its navigation alive.
  useLayoutEffect(()=>{
    const shell=window.withDesktop
    if(!shell?.site || !shell.observeSite)return
    const bar=document.getElementById('with-shell')!
    const account=document.getElementById('with-account')!
    const sync=()=>void shell.site?.('sync',{
      active:home&&!checking&&!auth&&!message&&!account.querySelector('.with-popover'),
      top:bar.getBoundingClientRect().height,account:user??0,
    })
    const stop=shell.observeSite(state=>{
      showSite(state)
      if(state.visit)visitRef.current(state.visit)
    })
    const resize=new ResizeObserver(sync)
    resize.observe(bar)
    const menu=new MutationObserver(sync)
    menu.observe(account,{childList:true,subtree:true})
    window.addEventListener('resize',sync)
    sync()
    return ()=>{stop();menu.disconnect();resize.disconnect();window.removeEventListener('resize',sync)}
  },[home,checking,auth,user,message])
  function success(id:Identity,remember:boolean){
    check(true);form(false)
    updates.current?.postMessage('signed-in')
    void enter(id,++sequence.current,true,remember)
  }
  const inform=useCallback(()=>{
    frame.current?.contentWindow?.postMessage({app:'with-title',signedIn:Boolean(user),active:home&&!auth},location.origin)
  },[home,auth,user])
  useEffect(()=>{
    if(user){
      sessionStorage.setItem('with.page',page)
      sessionStorage.setItem('with.canvasUser',String(user))
    }
    const informCanvas=()=>canvas.current?.contentWindow?.postMessage({app:'canvas-state',active:page==='canvas'},location.origin)
    const sendPool=()=>{
      const p=poolRef.current
      if(p && user===p.user) canvas.current?.contentWindow?.postMessage({app:'canvas-pool',...p},location.origin)
    }
    informCanvas()
    const ctrl=new AbortController(),opts={signal:ctrl.signal}
    window.addEventListener('with-workbench',()=>visit('desk'),opts)
    window.addEventListener('with-provider-pool',((e:CustomEvent)=>{
      poolRef.current=e.detail
      sendPool()
    }) as EventListener,opts)
    window.addEventListener('message',e=>{
      if(canvas.current && e.origin===location.origin && e.source===canvas.current.contentWindow && e.data?.app==='with-agent-report' && e.data?.payload && typeof e.data.payload==='object'){
        void window.withDesktop?.hub?.('report-agent-issue', e.data.payload as Record<string, unknown>).catch(()=>{})
        return
      }
      if(canvas.current && e.origin===location.origin && e.source===canvas.current.contentWindow && e.data?.app==='with-canvas'){
        if(e.data.page==='ready'){setWorkspace(undefined);informCanvas();sendPool()}
        else if(e.data.page==='controls'&&user===e.data.user){
          if(!e.data.controls||isWorkspaceControls(e.data.controls))setWorkspace(e.data.controls)
        }
        else if(e.data.page==='open-providers'){
          visit('desk')
          requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent('with-open-providers')))
        }
        else if(e.data.page==='provider-call'&&user&&user===e.data.user&&e.ports[0]){
          const conn=typeof e.data.connectionId==='string'?getActiveConnection(user,e.data.connectionId):undefined
          if(conn) conn.worker.postMessage({request:e.data.request},[e.ports[0]])
          else { e.ports[0].postMessage({error:'unavailable'}); e.ports[0].close() }
        }
        else if(page==='canvas' && ['home','desk'].includes(e.data.page))visit(e.data.page)
        return
      }
      if(!frame.current || e.origin!==location.origin || e.source!==frame.current.contentWindow || e.data?.app!=='with-home')return
      const dest=e.data.page
      if(dest==='ready')inform()
      else if(!home||auth)return
      else if(dest==='login')login()
      else if(dest==='canvas')visit('canvas')
      else if(dest==='workbench')visit('desk')
      else if(['website','account','prices','ranking','cloud','community','store'].includes(dest))openPublic(dest)
    },opts)
    window.addEventListener('keydown',e=>{
      if(!e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||document.querySelector('dialog[open]'))return
      if(e.key==='1'){
        e.preventDefault()
        visit('home')
      }else if(user&&(e.key==='2'||e.key==='3'||(e.key==='4'&&window.withDesktop?.hub))){
        e.preventDefault()
        visit(e.key==='2'?'desk':e.key==='3'?'canvas':'updates')
      }
    },opts)
    return ()=>ctrl.abort()
  },[inform,page,home,auth,checking,user,draft])
  // Keystrokes must not postpone pausing the hidden homepage.
  useEffect(()=>{
    const timer=window.setTimeout(inform,home&&!auth?0:250)
    return ()=>window.clearTimeout(timer)
  },[inform,home,auth])
  useEffect(()=>{
    if(page==='desk')return
    const media=new Set<HTMLVideoElement>()
    const parent=document.getElementById('studio')!
    const pause=(v:HTMLVideoElement)=>{if(!v.paused){media.add(v);v.pause()}}
    const onPlay=(event:Event)=>{if(event.target instanceof HTMLVideoElement)pause(event.target)}
    parent.querySelectorAll('video').forEach(pause)
    parent.addEventListener('play',onPlay,true)
    return ()=>{
      parent.removeEventListener('play',onPlay,true)
      for(const v of media) if(v.isConnected&&!document.hidden&&safeLocalGet('aieyra.portal.pause')!=='1') void v.play().catch(()=>{})
    }
  },[page,user])
  return <div className="with-client" data-page={page}>
    <Hints/>
    <div id="with-shell"><Titlebar page={page} user={user} busy={checking} login={login} visit={visit}
      workspace={workspace} agent={agent} site={site}/></div>
    <div className="with-views">
      {site.state==='local' ? <iframe className="with-home" ref={frame} src="/home" onLoad={inform} title="艾拉 API 官网" inert={!home||auth} aria-hidden={!home||auth}/> : home && (
        <section className="with-site" data-state={site.state} aria-label="官网">
          {site.state==='error' ? <><span>官网暂时无法打开</span><button type="button" onClick={()=>void window.withDesktop?.site?.('reload')}>重新加载</button></> :
            <span>{site.state==='ready' ? site.host : !auth && !message ? '正在打开官网…' : null}</span>}
        </section>
      )}
      <div id="studio" inert={page!=='desk'} aria-hidden={page!=='desk'}>
        {user && Editor ? <FrameContext.Provider value={setAgent}><Editor user={user} expire={expired} key={user}/></FrameContext.Provider> :
          <Guest login={login}/>}
      </div>
      {user && canvasUser===user && <iframe key={user} className="with-canvas" ref={canvas} src="/canvas" title="创作画布"
        inert={page!=='canvas'} aria-hidden={page!=='canvas'}/>}
      {page==='updates' && window.withDesktop?.hub && <UpdateHub user={user} login={login} active={page==='updates'}/>}
      {auth && !webAuth && <SignIn close={()=>{form(false);if(user&&destination.current)pick('desk')}} success={success}/>}
      {message && !auth && <div className="with-alert" role="status"><span>{message}</span>
        {failed&&<button type="button" onClick={()=>{notify('');check(true);retry(r=>r+1)}}>重试</button>}
        <button type="button" aria-label="关闭提示" onClick={()=>notify('')}><X/></button>
      </div>}
    </div>
  </div>
}
createRoot(mount).render(<ErrorBoundary label="Aieyra with 遇到界面异常"><Client/></ErrorBoundary>)
