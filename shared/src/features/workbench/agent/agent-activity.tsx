import { Check, ChevronRight, FileCode2, GitBranch, History, LoaderCircle, Sparkles, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { clock, type Progress } from '../progress'
import { getLiveRevision, live, subscribeLive, tailPreview, type Log } from './agent-ledger'
import { PlanCard, StepRow } from './agent-steps'

const nextView = { compact: 'expanded', expanded: 'collapsed', collapsed: 'compact' } as const
const viewLabels = { compact: '展开', expanded: '收起', collapsed: '预览' }
const quietKinds = new Set(['plan', 'memory'])

function activePlanStep(log: Log): string {
  if (log.planPhases?.length) {
    const phase =
      log.planPhases.find((p) => p.status === 'in_progress') ??
      log.planPhases.find((p) => p.status !== 'completed')
    const step =
      phase?.steps.find((s) => s.status === 'in_progress') ??
      phase?.steps.find((s) => s.status !== 'completed')
    return step?.step || phase?.title || ''
  }
  if (log.plan.length) {
    const idx = log.planStatuses?.findIndex((s) => s === 'in_progress') ?? -1
    if (idx >= 0) return log.plan[idx] || ''
    const clamped = Math.min(log.plan.length, Math.max(0, log.done))
    return clamped < log.plan.length ? log.plan[clamped] || '' : ''
  }
  return ''
}

export function Activity({ task }: { task: Progress }) {
  useSyncExternalStore(task.subscribe, task.getRevision, task.getRevision)
  useSyncExternalStore(subscribeLive, getLiveRevision, getLiveRevision)
  const [codeView, setCodeView] = useState<'compact' | 'expanded' | 'collapsed'>('compact')
  const [showEarlier, setShowEarlier] = useState(false)
  const [, setTick] = useState(0)
  const preRef = useRef<HTMLPreElement | null>(null)
  const log = live.get(task)
  const stream = log?.liveStream
  const streamLabel = stream?.label || ''
  useEffect(() => {
    if (streamLabel) setCodeView('compact')
  }, [streamLabel])
  useEffect(() => {
    const el = preRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [stream?.chars, codeView])
  useEffect(() => {
    if (!task.sending) return
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) setTick(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [task, task.sending])
  if (!log) return null
  const steps = log.events.filter((event) => {
    if (quietKinds.has(event.kind)) return false
    if (event.ok && (event.kind === 'inspect' || event.kind === 'apply')) return false
    if (event.kind === 'survey' && event.name === task.phase) return false
    return true
  })
  const hiddenCount = Math.max(0, steps.length - 8)
  const start = showEarlier ? 0 : hiddenCount
  const crew = log.crew?.some((worker) => worker.state === '调研中') ? log.crew : undefined
  const note = log.liveNote || log.say
  const thinking = log.liveThinking
  const showWaitRow = task.sending && !stream && !steps.some((event) => event.ok === undefined)
  if (!steps.length && !log.plan.length && !log.planPhases?.length && !crew && !note && !stream && !thinking && !showWaitRow) {
    return null
  }
  const isCodeStream = stream && (!stream.mode || stream.mode === 'code') && !!stream.text
  let previewCode = ''
  if (isCodeStream && codeView !== 'collapsed') {
    previewCode = codeView === 'expanded' ? stream.text : tailPreview(stream.text, 5, 520)
  }
  const liveDiffBefore =
    isCodeStream && codeView !== 'collapsed' && stream.beforePreview
      ? stream.beforePreview.split(/\r?\n/).slice(0, 4)
      : []

  const now = Date.now()
  const stageMs = task.stageElapsed(now)
  const idle = now - task.last
  const alive = task.heartbeatAlive(now)
  const planTarget = activePlanStep(log)
  let waitPhase = steps.length > 0 ? '分析上步结果并规划下一步' : '正在分析任务'
  if (task.phase === '上游排队中') waitPhase = '上游排队中'
  else if (task.phase === '正在思考') waitPhase = '模型深度思考中'
  else if (task.phase === '正在搜索') waitPhase = '联网检索中'
  else if (idle >= 10500 && alive) waitPhase = '等待模型输出'
  const waitVerb = task.round > 0 ? `第 ${task.round} 轮 · ${waitPhase}` : waitPhase
  let waitTarget = planTarget
  if (!waitTarget && idle >= 10500 && alive) waitTarget = '连接保活，等待模型吐出增量'
  else if (!waitTarget && idle >= 45000 && !alive) waitTarget = '未收到上游心跳'

  return (
    <div className="ey-steps" aria-label="最近执行步骤">
      {note && (
        <div className="ey-say">
          <i className="ey-say-dot" aria-hidden="true" />
          <span>{note}</span>
        </div>
      )}
      {(log.plan.length > 0 || (log.planPhases?.length ?? 0) > 0) && (
        <PlanCard
          plan={log.plan}
          done={log.done}
          statuses={log.planStatuses}
          phases={log.planPhases}
          goal={log.planGoal}
          defaultOpen
        />
      )}
      {hiddenCount > 0 && (
        <div className="ey-earlier-row">
          <button
            type="button"
            className="ey-log-btn"
            aria-pressed={showEarlier}
            onClick={() => setShowEarlier((v) => !v)}
          >
            <History />
            <span>{showEarlier ? '收起较早步骤' : `展开较早 ${hiddenCount} 步`}</span>
          </button>
        </div>
      )}
      {steps.slice(start).map((event, index) => (
        <StepRow
          key={event.id || start + index}
          event={event}
          expandable={event.ok !== undefined || Boolean(event.command)}
        />
      ))}
      {thinking && !isCodeStream && (
        <details className="ey-live-thinking" open>
          <summary>
            <Sparkles />
            <span>思考摘要</span>
            <ChevronRight className="ey-step-caret" aria-hidden="true" />
          </summary>
          <pre>{tailPreview(thinking, 6, 480)}</pre>
        </details>
      )}
      {isCodeStream && (
        <div
          className="ey-live-code"
          data-expanded={codeView === 'expanded' || undefined}
          data-compact={codeView === 'compact' || undefined}
        >
          <div className="ey-live-code-head">
            <FileCode2 />
            <span>{stream.label}</span>
            <small>
              {stream.lines} 行 · {stream.chars.toLocaleString()} 字符
            </small>
            <button type="button" onClick={() => setCodeView((v) => nextView[v])}>
              {viewLabels[codeView]}
            </button>
          </div>
          {liveDiffBefore.length > 0 && (
            <div className="ey-live-diff-old" aria-hidden="true">
              {liveDiffBefore.map((line, idx) => (
                <div key={`${line}:${idx + 1}`} className="ey-diff-line ey-diff-del">
                  <span>-</span>
                  <code>{line || ' '}</code>
                </div>
              ))}
            </div>
          )}
          {previewCode && <pre ref={preRef}>{previewCode}</pre>}
        </div>
      )}
      {stream && !isCodeStream && (
        <div className="ey-step-row ey-live-prep" data-running="true">
          {stream.mode === 'cmd' ? <SquareTerminal /> : <LoaderCircle className="ey-spin" />}
          <span className="ey-step-label">
            <em className="ey-verb">{stream.label}</em>
            {stream.text && (
              <>
                {' '}
                <code className="ey-target">$ {stream.text}</code>
              </>
            )}
          </span>
        </div>
      )}
      {showWaitRow && (
        <div className="ey-step-row ey-live-prep ey-live-wait" data-running="true">
          <LoaderCircle className="ey-spin" />
          <span className="ey-step-label">
            <em className="ey-verb">{waitVerb}</em>
            {waitTarget && (
              <>
                {' '}
                <code className="ey-target">{waitTarget}</code>
              </>
            )}
          </span>
          <span className="ey-step-meta">
            {alive && (
              <span className="ey-hb-tag" title="连接保活心跳正常">
                <i className="ey-hb-dot" aria-hidden="true" />
                保活
              </span>
            )}
            <small className="ey-ms">{clock(stageMs)}</small>
          </span>
        </div>
      )}
      {crew?.map((worker) => {
        const running = worker.state === '调研中'
        return (
          <div key={worker.name} className="ey-step-row" data-running={running || undefined}>
            {running ? <LoaderCircle className="ey-spin" /> : <GitBranch />}
            <span className="ey-step-label">
              <em className="ey-verb">{worker.name}</em>{' '}
              <code className="ey-target">{worker.target ? `查看 ${worker.target}` : worker.state}</code>
            </span>
            <span className="ey-step-meta">
              <small>{worker.steps} 步</small>
              {worker.state === '已交接' && <Check aria-label="完成" className="ey-ok" />}
            </span>
          </div>
        )
      })}
    </div>
  )
}
