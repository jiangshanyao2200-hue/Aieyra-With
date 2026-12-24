import {
  ArrowUpRight,
  Globe,
  Image,
  LoaderCircle,
  RotateCcw,
  TriangleAlert,
} from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'

import { Eyra, LiveReply, You, type Speaker } from './answer'
import { clock, generationBudget, type Progress } from './progress'
import { WorkLog } from './work-log'
import { local } from './local'

function formatCompactTokens(tokens?: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(1)}M`
  if (tokens >= 100000) return `${Math.round(tokens / 1000)}K`
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`
  return String(Math.round(tokens))
}

function useClock(task: Progress) {
  useSyncExternalStore(task.subscribe, task.getRevision, task.getRevision)
  const [, update] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) update(Date.now())
    }, 1000)
    const sync = () => update(Date.now())
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [task])
  return Date.now()
}

export function WorkStatus({
  task,
  role,
  partial,
  prompt,
  person,
  preview,
}: {
  task: Progress
  role?: Speaker
  partial: string
  prompt: string
  person: Speaker
  preview: (url: string) => void
}) {
  const now = useClock(task)
  const age = now - task.since
  const idle = now - task.last
  const stageMs = task.stageElapsed(now)
  const alive = task.heartbeatAlive(now)
  const slow = task.sending && idle >= 45000
  const offline = (!local || task.sending) && typeof navigator !== 'undefined' && navigator.onLine === false
  const picture = task.operation === '生图' || task.operation === '改图'
  const trace = task.snapshot()
  const pending = task.operation === '构思' || picture
  const timeLeft = clock(Math.max(0, Math.min(generationBudget - idle, 600000 - age)))
  const idleSec = Math.floor(idle / 1000)
  const message = offline
    ? '网络已断开，请检查连接'
    : alive
      ? `连接保活中，模型已 ${idleSec} 秒未输出新内容（可能正在深度思考或上游整段缓冲）`
      : `上游已静默 ${idleSec} 秒（未收到心跳）`
  const stalled =
    local &&
    task.sending &&
    idle >= 10500 &&
    ['正在思考', '已发送请求', '上游排队中', '已收到响应', '正在准备回复', '正在回答', task.outputLabel].includes(
      task.phase
    )
  let stalledLabel = task.connected ? '等待模型继续响应' : '等待服务响应'
  if (alive) {
    if (task.phase === '正在思考') stalledLabel = '连接保活，模型深度思考中'
    else if (task.phase === '上游排队中') stalledLabel = '连接保活，上游排队中'
    else stalledLabel = '连接保活，等待模型思考或生成'
  }
  const phase = ['准备请求', '正在连接', '等待正文', '等待响应'].includes(task.phase) ? '等待回复' : task.phase
  const label = stalled ? stalledLabel : phase
  const waiting = !partial && ['已发送请求', '上游排队中', '已收到响应', '等待回复', '正在准备回复'].includes(label)
  const showStage = task.sending && stageMs >= 3000
  const photo = task.photo
  const metrics = task.metrics
  const ctxLabel = formatCompactTokens(metrics?.context)
  const hasMetrics = Boolean(ctxLabel || metrics?.cacheHit !== undefined || metrics?.tokPerSec)
  let mark = <LoaderCircle className="work-spinner" />
  if (offline || slow) mark = <TriangleAlert />
  else if (picture) mark = <Image />
  else if (task.phase === '正在搜索') mark = <Globe />
  return (
    <div className="exchange live">
      {prompt && (
        <>
          <You person={person} />
          {photo && (
            <button
              className="sent-photo"
              type="button"
              aria-label="预览已发送的参考图"
              onClick={() => preview(photo)}
            >
              <img src={task.photo} alt="已发送的参考图" />
            </button>
          )}
          {task.documentName && (
            <div className="sent-file">{task.documentName}</div>
          )}
          <div className="question preserve">{prompt}</div>
        </>
      )}
      <Eyra model={task.model} role={role} />
      {task.lead && <div className="image-lead bubble">{task.lead}</div>}
      <div className="work-track" data-slow={slow || offline}>
        <WorkLog trace={trace} live prompt={task.imagePrompt}>
          {mark}
          {task.round > 0 && <span className="work-round">第 {task.round} 轮</span>}
          <strong role="status">{label}</strong>
          {task.sending && alive && idle >= 10500 && (
            <i className="work-hb" aria-hidden="true" title="连接保活心跳正常" />
          )}
          {task.outputLabel && task.chars > 0 && <small>已接收 {task.chars} 字符</small>}
          <time data-waiting={waiting} title="总用时">{clock(now - task.started)}</time>
          {showStage && (
            <span className="work-stage" title="当前阶段已用时">本步 {clock(stageMs)}</span>
          )}
          {hasMetrics && (
            <span className="work-metrics">
              {ctxLabel && <span>上下文 {ctxLabel}</span>}
              {metrics?.cacheHit !== undefined && <span>缓存 {metrics.cacheHit}%</span>}
              {metrics?.tokPerSec ? <span>{metrics.tokPerSec} tok/s</span> : null}
            </span>
          )}
          {task.searchQuery && (
            <span className="work-query" title={task.searchQuery}>搜索「{task.searchQuery}」</span>
          )}
        </WorkLog>
        {local?.activity && <local.activity task={task} />}
        {(slow || offline) && (
          <div className="work-warning">
            {message}　距超时 {timeLeft}
          </div>
        )}
        {!!task.switched && (
          <div className="work-switch">
            <RotateCcw />
            本次已切换至 {task.switched}
          </div>
        )}
      </div>
      {partial ? (
        <LiveReply text={partial} plain={task.plain} />
      ) : pending && (
        <div className="pending-art" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      )}
    </div>
  )
}
export function ReturnToTask({ task, go }: { task: Progress; go: () => void }) {
  const now = useClock(task)
  return (
    <button
      type="button"
      className="return-work"
      onClick={go}
      aria-label="返回进行中的会话"
    >
      <LoaderCircle className="work-spinner" />
      <b>{task.thread.title || '新对话'}</b>
      <span>{task.phase}</span>
      <time>{clock(now - task.started)}</time>
      <ArrowUpRight />
    </button>
  )
}

export function PolishStatus({ task }: { task: Progress }) {
  const at = useClock(task)
  return (
    <span>
      润色中　{clock(at - task.started)}
      {at - task.last > 30000 ? '　等待响应' : ''}
      {task.switched ? `　${task.switched}` : ''}
    </span>
  )
}

// Use the existing title rail so tracking a long response never covers its text.
type ShortcutProps = { task: Progress; onInspect: () => void }
export function StatusShortcut({ task, onInspect }: ShortcutProps) {
  const [outside, setOutside] = useState(false)
  useEffect(() => {
    const anchor = document.querySelector<HTMLElement>(
      '.exchange.live .work-track'
    )
    if (!anchor || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => setOutside(!entry.isIntersecting),
      { root: anchor.closest('.feed') }
    )
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [task])
  return outside ? <Shortcut task={task} onInspect={onInspect} /> : null
}
function Shortcut({ task, onInspect }: ShortcutProps) {
  const now = useClock(task)
  const slow = now - task.last >= 30000
  const go = () => {
    const anchor = document.querySelector<HTMLElement>(
      '.exchange.live .work-track'
    )
    const log = anchor?.querySelector('details')
    onInspect()
    if (log) log.open = true
    anchor?.scrollIntoView({
      block: 'center',
      behavior: 'instant',
    })
    log?.querySelector('summary')?.focus({ preventScroll: true })
  }
  return (
    <button
      className="task-shortcut"
      type="button"
      aria-label="查看当前进度"
      onClick={go}
    >
      {slow ? <TriangleAlert /> : <LoaderCircle className="work-spinner" />}
      <span>{slow ? '等待响应' : task.phase}</span>
      <time>{clock(now - task.started)}</time>
    </button>
  )
}
