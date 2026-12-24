import {useEffect, useRef, useState} from 'react'
import {ArrowDownToLine, Check, RefreshCw, RotateCcw} from 'lucide-react'
import './updates.css'

declare const __WITH_VERSION__: string
export const version = __WITH_VERSION__
export type UpdateState = {
  version?: string
  automatic: boolean
  phase: string
  percent?: number
  checked?: number
  next?: string
  note?: string
  hotReloadable?: boolean
}

function message(s:UpdateState) {
  if (s.phase==='auth_required') return '登录后即可从香港节点获取增量更新。'
  if (s.phase==='applying') return '正在平滑热重载到新版本…'
  if (s.phase==='starting') return '正在确认新版能否正常启动…'
  if (s.phase==='checking') return '正在检查更新…'
  if (s.phase==='downloading') return '正在准备更新 · '+(s.percent || 0)+'%'
  if (s.phase==='invalid') return '更新未通过验证，已保留原版本。'
  if (s.phase==='storage') return '无法保存更新，请检查剩余空间和目录权限。'
  if (s.phase==='restored') return '上次更新未能启动，已恢复可用版本。'
  if (s.next) return s.next+' 已就绪。可立即重启应用生效，或继续工作。'
  if (s.phase==='base') return '此更新需要新版桌面安装包，请前往官网下载。'
  if (s.phase==='offline') return '暂时连不上更新服务，当前版本仍可使用。'
  if (s.phase==='waiting') return '暂时没有向此设备推送的更新。'
  if (s.phase==='current') return '已是最新版本'
  if (s.phase==='unavailable') return window.withDesktop?'此环境未启用在线更新。':'本机 WebUI 随主机版本更新。'
  return s.automatic?'后台自动下载，重开应用时更新。':'自动下载已暂停，仍可手动检查。'
}

export function Release() {
  const api=window.withDesktop?.update
  const [state,show]=useState<UpdateState>({phase:api?'idle':'unavailable',automatic:!!api})
  const [toggling,setToggling]=useState(false)
  const [restarting,setRestarting]=useState(false)
  const actionSeq=useRef(0)
  const busy=['checking','downloading','starting'].includes(state.phase) || restarting
  async function listen(action:'status'|'check'|'enable'|'disable'|'restart') {
    if(!api)return
    const isUserAction = action !== 'status'
    const n = isUserAction ? ++actionSeq.current : actionSeq.current
    if (action==='enable'||action==='disable') setToggling(true)
    if (action==='restart') setRestarting(true)
    try {
      const result=await api(action)
      if(result && n===actionSeq.current)show(result)
    } catch {
      if(n===actionSeq.current)show({phase:'unavailable',automatic:false})
      setRestarting(false)
    } finally {
      if (action==='enable'||action==='disable') setToggling(false)
    }
  }
  useEffect(()=>{
    if(!api)return
    void listen('status')
    const timer=window.setInterval(()=>{if(!document.hidden)void listen('status')},busy?420:4000)
    return ()=>{window.clearInterval(timer);actionSeq.current++}
  },[api,busy])
  const active=api && state.phase!=='unavailable'
  return <section className="with-release with-update" aria-label="应用更新">
    <div className="with-update-top">
      <strong>Aieyra with</strong>
      <span>{state.version || version}</span>
      {active && state.next && !restarting && <button type="button" className="with-update-restart" onClick={()=>void listen('restart')}>
        <RotateCcw/>立即重启更新
      </button>}
      {active && <button type="button" disabled={busy} onClick={()=>void listen('check')}>
        <RefreshCw className={busy?'with-spinning':''}/>检查更新
      </button>}
    </div>
    <div className="with-update-state">
      <div role="status">{state.next?<ArrowDownToLine/>:state.phase==='current'?<Check/>:null}{message(state)}</div>
      {active && <label>
        <input type="checkbox" role="switch" disabled={toggling} checked={state.automatic} onChange={e=>void listen(e.target.checked?'enable':'disable')}/>
        自动下载
      </label>}
    </div>
    {state.phase==='downloading' && <progress max={100} value={state.percent || 0} aria-label="更新进度"/>}
    {!!state.note && <p>{state.note}</p>}
  </section>
}
