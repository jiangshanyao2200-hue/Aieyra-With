import type { ReactNode } from 'react'
import { ChevronDown, Clock3 } from 'lucide-react'

import { clock, type Trace } from './progress'

export function WorkLog({
  trace,
  live = false,
  children,
  prompt,
}: {
  trace: Trace
  live?: boolean
  children?: ReactNode
  prompt?: string
}) {
  return (
    <details className='work-log'>
      <summary className={live ? 'work-heading' : undefined} title={live ? '展开工作记录' : undefined}>
        {children ?? <><Clock3 />工作记录<time>{clock(trace.elapsed)}</time></>}
        <ChevronDown />
      </summary>
      <LogBody trace={trace} prompt={prompt} />
    </details>
  )
}

export function LogBody({trace,prompt}:{trace:Trace;prompt?:string}){
 return <>
      <ol>
        {trace.steps.map((s, i) => (
          <li key={`${String(s.at)}-${String(i)}`}>
            <time>{clock(s.at)}</time>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>
      {prompt && (
        <div className='work-output'>
          <b>生图提示词</b>
          <p>{prompt}</p>
        </div>
      )}
      {!!trace.sources?.length && (
        <div className='work-output'>
          <b>来源</b>
          {trace.sources.map((url) => (
            <p key={url}>{url}</p>
          ))}
        </div>
      )}
      {trace.requestId && (
        <small>
          请求编号 <code>{trace.requestId}</code>
        </small>
      )}
    </>
}
