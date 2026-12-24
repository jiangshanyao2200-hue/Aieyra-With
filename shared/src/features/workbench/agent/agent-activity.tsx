import { Check, FileCode2, GitBranch, History, LoaderCircle, SquareTerminal } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Progress } from '../progress'
import { getLiveRevision, live, subscribeLive, tailPreview } from './agent-ledger'
import { PlanCard, StepRow } from './agent-steps'

const nextView = { compact: 'expanded', expanded: 'collapsed', collapsed: 'compact' } as const
const viewLabels = { compact: '展开', expanded: '收起', collapsed: '预览' }
const quietKinds = new Set(['plan', 'memory'])

export function Activity({ task }: { task: Progress }) {
  useSyncExternalStore(task.subscribe, task.getRevision, task.getRevision)
  useSyncExternalStore(subscribeLive, getLiveRevision, getLiveRevision)
  const [codeView, setCodeView] = useState<'compact' | 'expanded' | 'collapsed'>('compact')
  const [showEarlier, setShowEarlier] = useState(false)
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
  if (!steps.length && !log.plan.length && !log.planPhases?.length && !crew && !note && !stream) return null
  const isCodeStream = stream && (!stream.mode || stream.mode === 'code') && !!stream.text
  let previewCode = ''
  if (isCodeStream && codeView !== 'collapsed') {
    previewCode = codeView === 'expanded' ? stream.text : tailPreview(stream.text, 5, 520)
  }
  const liveDiffBefore =
    isCodeStream && codeView !== 'collapsed' && stream.beforePreview
      ? stream.beforePreview.split(/\r?\n/).slice(0, 4)
      : []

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
