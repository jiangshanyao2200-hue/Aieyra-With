import {useEffect, useRef, useState} from 'react'
import {X} from 'lucide-react'
import {loadSignIn, PortalError} from '@/features/home/portal-api'
import type {PortalSession} from '@/features/home/portal-navigation'
import {Welcome} from './library'

type Form = 'login'|'otp'|'register'|'forgot'
type Retention = {available:boolean;enabled:boolean}
export type Identity = PortalSession & {kept:boolean}

export async function who(signal:AbortSignal):Promise<Identity>{
  const response=await fetch('/api/aieyra/session',{
    credentials:'same-origin',redirect:'error',mode:'same-origin',cache:'no-store',
    signal:AbortSignal.any([signal,AbortSignal.timeout(14000)]),
  })
  if (!response.ok) throw new PortalError('登录状态未确认',undefined,response.status)
  const result=await response.json()
  if(!result.success || !Number.isSafeInteger(result.data?.id)||result.data.id<=0) throw new Error('账号校验失败')
  return {...result.data,kept:response.headers.get('X-With-Kept')==='yes'}
}
const copy={
  login:['登录到艾拉 Token','使用你的艾拉号账号登录。'],
  register:['注册艾拉号','创建账号后即可登录艾拉 Token。'],
  otp:['验证身份','输入验证器的动态码或备用码。'],
  forgot:['找回密码','使用账号绑定的邮箱重设密码。'],
}
export function SignIn({close,success}:{close:()=>void;success:(data:Identity,remember:boolean)=>void}) {
  const [form,change]=useState<Form>('login')
  const [retry,again]=useState(0)
  const [error,fail]=useState(false)
  const [retention,update]=useState<Retention>()
  const [changing,saving]=useState(false)
  const box=useRef<HTMLDivElement>(null)
  const panel=useRef<HTMLDivElement>(null)
  const current=useRef(success)
  const saved=useRef(retention)
  saved.current=retention
  current.current=success
  const busy=()=>Boolean(box.current?.querySelector('fieldset[disabled]'))
  function cancel(){if(!busy()&&!changing)close()}
  useEffect(()=>{
    const api=window.withDesktop
    if(api) void api.retention().then(update).catch(()=>update({available:false,enabled:false}))
  },[])
  useEffect(()=>{
    const el=box.current!
    const ctrl=new AbortController(),signal=ctrl.signal
    let feedback:MutationObserver|undefined
    fail(false)
    el.textContent='正在加载…'
    void loadSignIn(signal).then(async ([{renderAuth},policy])=>{
      if(signal.aborted)return
      await renderAuth(el,form,{
        session:()=>who(signal),
        signedIn:data=>{if(!signal.aborted)current.current(data as Identity,!!saved.current?.enabled)},
        go:page=>{
          if(!signal.aborted&&(page==='login'||page==='register'||page==='forgot'||page==='otp'))change(page)
        },
      },signal,policy)
      if(!signal.aborted){
        // Keep the website's auth and MFA handling. Expose form errors immediately
        // in the compact layout so a failed submit never looks like a silent click.
        const result=el.querySelector<HTMLElement>('.panel-feedback')
        if(result && (form==='login'||form==='otp')){
          result.setAttribute('role','alert')
          const reflect=()=>{
            const message=result.textContent?.trim()||''
            if(!message)return
            if(/用户名或密码|账号或密码|账户或密码|username or password/i.test(message) && !message.includes('显示昵称')){
              result.textContent=message+' 请使用注册用户名或邮箱，不能用显示昵称。'
            }
            if(message==='登录已提交。请再确认一次会话。')result.textContent='账号已提交，但还没确认登录状态。请点击「确认登录状态」重试，或关闭后重新登录。'
            result.scrollIntoView({block:'nearest',behavior:'instant'})
          }
          feedback=new MutationObserver(reflect)
          feedback.observe(result,{childList:true,subtree:true,characterData:true})
          el.addEventListener('invalid',e=>{
            const item=e.target as HTMLInputElement
            if(item.name==='consent') result.textContent='请先阅读并同意用户协议和隐私政策。'
          },{signal,capture:true})
          el.addEventListener('input',()=>{
            if(result.textContent)result.textContent=''
          },{signal})
        }
        el.querySelector('input')?.focus({preventScroll:true})
        panel.current?.querySelector('.with-signin')?.scrollTo(0,0)
      }
    }).catch(()=>{
      if(!signal.aborted){el.textContent='暂时无法连接艾拉 Token，请检查网络。';fail(true)}
    })
    return ()=>{feedback?.disconnect();ctrl.abort();el.replaceChildren()}
  },[form,retry])
  return <div className="with-auth-shade" onMouseDown={e=>{if(e.target===e.currentTarget)cancel()}}>
    <div className="with-auth" role="dialog" aria-modal="true" ref={panel} aria-labelledby="with-credential-heading"
      onKeyDown={e=>{
        if (e.key==='Escape' && !panel.current?.querySelector('dialog[open]')){e.preventDefault();cancel()}
        if (e.key==='Tab') {
          const focusable=[...e.currentTarget.querySelectorAll<HTMLElement>('input,button,a[href]')].filter(el=>!el.matches(':disabled')&&el.getClientRects().length)
          const first=focusable[0],last=focusable.at(-1)
          if (e.shiftKey && e.target===first) { e.preventDefault();last?.focus() }
          else if (!e.shiftKey && e.target===last) { e.preventDefault(); first?.focus() }
        }
      }}>
      <button type="button" className="with-dismiss" aria-label="关闭登录" title="关闭登录" onClick={cancel}><X/></button>
      <Welcome title={copy[form][0]} subtitle={copy[form][1]}>
        <div className="inline-auth" onSubmitCapture={e=>{if(changing){e.preventDefault();e.stopPropagation()}}}>
          <div ref={box}/>
          {error&&<button className="plain" type="button" onClick={()=>again(v=>v+1)}>重新加载</button>}
        </div>
        {form==='login' && window.withDesktop && retention && (retention.available
          ? <label className="with-retain"><input type="checkbox" checked={retention.enabled} disabled={changing}
              onChange={e=>{
                if(busy())return
                saving(true)
                void window.withDesktop!.remember(e.target.checked).then(enabled=>update({available:true,enabled})).finally(()=>saving(false))
              }}/>在这台电脑上保持登录</label>
          : <p className="with-retain" role="status">系统加密暂不可用，本次登录仅在窗口开启期间有效。</p>)}
      </Welcome>
    </div>
  </div>
}
