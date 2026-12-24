import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {Cable,Check,Monitor,Plug,X} from 'lucide-react'
import {connectMcp,mcpInfo,releaseMcp} from './mcp'
export function ToolPanel({scope,busy}:{scope:string;busy:boolean}){
  const ref=useRef<HTMLDialogElement>(null)
  const pending=useRef<AbortController|null>(null)
  const [open,setOpen]=useState(false)
  const [working,start]=useState(false)
  const [service,save]=useState<{host:string;names:string[]}|undefined>(()=>mcpInfo(scope))
  const [url,type]=useState('')
  const [error,warn]=useState('')
  useEffect(()=>{
    save(mcpInfo(scope))
    const sync=()=>save(mcpInfo(scope))
    window.addEventListener('with-mcp-changed',sync)
    return ()=>{pending.current?.abort();window.removeEventListener('with-mcp-changed',sync)}
  },[scope])
  useLayoutEffect(()=>{
    if(open && ref.current && !ref.current.open)ref.current.showModal()
  },[open])
  async function connect(){
    if(working||busy)return
    const ctrl=new AbortController()
    pending.current=ctrl
    start(true);warn('')
    try{
      const info=await connectMcp(scope,url,ctrl.signal)
      if(!ctrl.signal.aborted)save(info)
    }catch{if(!ctrl.signal.aborted)warn('未取得只读工具。请检查 HTTPS 地址、跨域设置及 MCP 协议版本。')}
    finally{pending.current=null;start(false)}
  }
  return <>
    <button type="button" className="icon ey-extra" title={service?'已连接 '+service.host:'电脑操作与 MCP'} aria-label="更多 Agent 工具"
      aria-haspopup="dialog" aria-pressed={!!service} disabled={busy} onClick={()=>setOpen(true)}><Plug/></button>
    {open&&createPortal(<dialog ref={ref} className="eyra-dialog ey-tools" aria-label="Agent 工具" onClose={()=>{pending.current?.abort();setOpen(false)}}>
      <header><Plug/><strong>Agent 工具</strong><button type="button" aria-label="关闭工具面板" onClick={()=>setOpen(false)}><X/></button></header>
      <strong className="ev-file"><Monitor/>电脑操作</strong>
      <p>默认从用户主目录开始。文件夹按钮可切换起始目录。两种模式都可访问当前系统用户有权限使用的本机路径。</p>
      <p>YOLO 自动读写文件、运行命令和调用已连接的工具。切到「确认」可逐次审核写入、命令和 MCP 调用。相关文件片段会发送给所选模型。</p>
      <p>输入「电脑 打开模型价格」可在 Home 查看价格。也支持打开官网、艾拉OS。不会接管系统鼠标和键盘。</p>
      <strong className="ev-file"><Cable/>MCP · 仅当前对话</strong>
      <p>连接可信的只读工具后，Agent 会自动将其作为可用工具按需调用。YOLO 自动调用，确认模式先展示参数。</p>
      {!service?<><label>服务地址<input type="url" autoComplete="off" spellCheck={false} placeholder="https://example.org/mcp"
        value={url} disabled={working} onChange={e=>type(e.target.value)}/></label>
        <p>支持 MCP 2026-07-28 的 Streamable HTTP。请使用允许跨域的免登录地址，勿填写密钥。</p></>:
        <div className="ev-prompt"><strong className="ev-file"><Check/>{service.host}</strong>{service.names.join(' · ')}</div>}
      {error&&<p role="alert">{error}</p>}
      <footer>{service?<button type="button" onClick={()=>{releaseMcp(scope);save(undefined);type('')}}>断开连接</button>:
        <button type="button" className="ev-primary" disabled={working||!url.trim()} onClick={()=>void connect()}>{working?'连接中…':'连接服务'}</button>}</footer>
    </dialog>,document.body)}
  </>
}
