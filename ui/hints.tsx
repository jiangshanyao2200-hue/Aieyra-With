import {useEffect} from 'react'

export function Hints(){
  useEffect(()=>{
    const hint=document.createElement('div')
    hint.id='eyra-hover-hint'
    hint.setAttribute('role','tooltip')
    hint.hidden=true
    document.body.appendChild(hint)
    let current:HTMLElement|null=null,timer=0,original:string|null=null
    const clear=()=>{
      clearTimeout(timer)
      if(current&&original&&!current.hasAttribute('title'))current.title=original
      if(current?.getAttribute('aria-describedby')===hint.id)current.removeAttribute('aria-describedby')
      current=null
      original=null
      hint.hidden=true
    }
    const open=(e:Event)=>{
      const target=e.target instanceof Element?e.target.closest<HTMLElement>('button,a[title],[role="button"]'):null
      if(!target||current===target)return
      clear()
      if(target.closest('dialog,.with-client[data-page="home"],[inert]')||target.matches(':disabled')||
        (e.type==='focusin'&&!target.matches(':focus-visible'))||(e instanceof PointerEvent&&e.pointerType==='touch'))return
      const value=(target.title||(!target.textContent?.trim()&&target.getAttribute('aria-label'))||'').trim()
      if(!value||value.length>250)return
      original=target.getAttribute('title')
      current=target
      if(original)target.removeAttribute('title')
      timer=window.setTimeout(()=>{
        if(!target.isConnected||target.closest('[inert]')||current!==target){clear();return}
        const rect=target.getBoundingClientRect()
        if(!rect.width||!rect.height){clear();return}
        hint.textContent=value
        hint.hidden=false
        if(!target.hasAttribute('aria-describedby'))target.setAttribute('aria-describedby',hint.id)
        const left=Math.min(innerWidth-hint.offsetWidth-9,Math.max(9,rect.left+(rect.width-hint.offsetWidth)/2))
        const above=rect.top-hint.offsetHeight-8
        hint.style.left=Math.round(left)+'px'
        hint.style.top=Math.round(above>6?above:rect.bottom+8)+'px'
      },e.type==='focusin'?80:360)
    }
    const leave=(e:Event)=>{if(!current?.contains((e as FocusEvent).relatedTarget as Node|null))clear()}
    const ctrl=new AbortController(),opts={signal:ctrl.signal,capture:true}
    for(const key of ['pointerover','focusin'])document.addEventListener(key,open,opts)
    for(const key of ['pointerout','focusout'])document.addEventListener(key,leave,opts)
    for(const key of ['keydown','pointerdown','scroll'])document.addEventListener(key,clear,opts)
    window.addEventListener('blur',clear,opts)
    window.addEventListener('resize',clear,opts)
    return ()=>{ctrl.abort();clear();hint.remove()}
  },[])
  return null
}
