import {useEffect,useState} from 'react'
import {PanelLeftClose,PanelLeftOpen,Plus,Trash2} from 'lucide-react'
import type {LocalWorkbench} from '@/features/workbench/local'
import {latestUsage,isDesktopBudget} from '@/features/workbench/session'

const number=(n:number)=>n.toLocaleString('en-US')
const percent=(p:number)=>p===0?'0%':p<0.01?'<1%':p<1&&p>=0.995?'99%':p>=10?'999+%':Math.round(100*p)+'%'
function Gauge({value,label}:{value?:number;label:string}){
  return <span className="rail-gauge">
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="13"/>
      {value!==undefined&&value>0&&<circle cx="16" cy="16" r="13" pathLength="100"
        transform="rotate(-90 16 16)" strokeDasharray={String(Math.min(100,value*100))+' 100'}/>}
    </svg>
    <b>{value===undefined?'—':percent(value)}</b><small>{label}</small>
  </span>
}
export const AgentRail:NonNullable<LocalWorkbench['rail']>=({thread,count,budget,busy,locked,expanded,toggle,create,remove,inspect,reveal})=>{
  const usage=latestUsage(thread)
  const cached=usage?.cached
  const hit=usage&&typeof cached==='number'&&cached>=0&&usage.input>0&&cached<=usage.input?cached/usage.input:undefined
  const toggleText=expanded?'收起侧栏':'展开侧栏'
  const title=thread.title||'Agent'
  const info='预计上下文 '+number(count)+' / '+number(budget)+' tokens · '+(hit===undefined?'暂无缓存回执':'上轮缓存命中 '+(100*hit).toFixed(1)+'%')
  return <header className="agent-rail" aria-label="会话控制">
    <button type="button" ref={reveal} aria-label={toggleText} aria-controls="workspace-menu" aria-expanded={expanded}
      title={toggleText} onClick={toggle}>{expanded?<PanelLeftClose/>:<PanelLeftOpen/>}</button>
    {!expanded&&<button type="button" aria-label="新建对话" title="新建对话" disabled={locked} onClick={create}><Plus/></button>}
    <div className="rail-subject"><h1 title={title} dir="auto">{title}</h1></div>
    <button className="rail-usage" type="button" aria-label="上下文与缓存" title={info} aria-description={info}
      disabled={locked} onClick={inspect} data-high={count>=budget*.8||undefined}>
      <Gauge label="上下文" value={count/budget}/>
      <Gauge label="缓存" value={hit}/>
    </button>
    {!!thread.turns.length&&<button className="rail-remove" type="button" aria-label="删除对话" title="删除对话" disabled={busy} onClick={remove}>
      <Trash2/>
    </button>}
  </header>
}
export const BudgetEditor:NonNullable<LocalWorkbench['budgetEditor']>=({value,apply,busy})=>{
  const [raw,set]=useState(String(value))
  useEffect(()=>set(String(value)),[value])
  const next=Number(raw)
  const valid=/^[0-9]+$/.test(raw)&&isDesktopBudget(next)
  return <form className="agent-budget" onSubmit={e=>{e.preventDefault();if(valid&&!busy)apply(next)}}>
    <label htmlFor="agent-token-limit">上下文预算</label>
    <div>
      <input id="agent-token-limit" type="text" inputMode="numeric" maxLength={9}
        aria-invalid={!valid} aria-describedby="agent-budget-hint" disabled={busy} autoComplete="off"
        value={raw} onChange={e=>set(e.target.value.replace(/[,，\s]/g,''))}/>
      <span>tokens</span>
      <button type="submit" disabled={busy||!valid||next===value}>{value===next?'已应用':'应用'}</button>
    </div>
    <div className="agent-presets">{[8,32,64,128,256,512,1024].map(k=>
      <button type="button" key={k} aria-pressed={value===k*1024} disabled={busy} onClick={()=>{set(String(k*1024));apply(k*1024)}}>{k===1024?'1M':k+'K'}</button>)}</div>
    <small id="agent-budget-hint" role="status">{valid?'可自定义 4,096 至 2,097,152 tokens，实际可用长度取决于模型和分组。':'请输入 4,096 至 2,097,152 之间的整数。'}</small>
  </form>
}
