import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Compass,
  FolderOpen,
  GitBranch,
  Sparkles,
  SquareTerminal,
} from 'lucide-react'
import type { Turn } from '../session'
import {
  aggregateDiff,
  cacheSummary,
  contextSummary,
  formatMs,
  formatTokenCount,
  groupTimeline,
  hiddenMetaKinds,
  record,
  speedSummary,
} from './agent-ledger'
import { PlanCard, StepRow } from './agent-steps'

export function Receipt({ turn }: { turn: Turn }) {
  const log = record(turn)
  if (!log) return null
  const files = new Set(
    log.events
      .filter((e) => e.ok && ['edit', 'write'].includes(e.kind))
      .map((e) => e.path || e.name.split(' ').slice(1).join(' '))
  )
  const diff = aggregateDiff(log.events)
  const stats = cacheSummary(log.rounds)
  const ctxTokens = contextSummary(log.rounds)
  const ctxLabel = formatTokenCount(ctxTokens)
  const speed = speedSummary(log.rounds)
  const timeline = groupTimeline(log.events)
  const stepCount = log.events.filter((e) => !hiddenMetaKinds.has(e.kind)).length
  const label = stepCount ? '执行记录' : '任务状态'
  const heading = log.crew ? '子代理协作' : label
  const TaskIcon = log.dual ? GitBranch : SquareTerminal
  const showPlan = (log.plan.length > 0 || (log.planPhases?.length ?? 0) > 0) && (!log.artifact || !!turn.lead)
  const hasNotes = log.notes.length > 0 || log.checkpoints.length > 0
  const hasCheckEvent = log.events.some((e) => e.kind === 'check')
  const standaloneChecks = hasCheckEvent ? [] : log.checks ?? []
  const rawUnlinked = log.commentary?.filter((line) => !log.events.some((e) => e.note === line)) ?? []
  const unlinkedCommentary = rawUnlinked.filter(
    (line, idx) => !rawUnlinked.slice(idx + 1).some((later) => later.startsWith(line))
  )
  const metaParts = [
    ctxLabel ? `上下文 ${ctxLabel}` : '',
    stats?.hit !== undefined ? `缓存 ${stats.hit}%` : '',
    speed !== undefined ? `${speed} tok/s` : '',
  ].filter(Boolean)
  let lastNote = ''

  return (
    <details className="ey-report">
      <summary>
        {log.artifact ? <Sparkles /> : <TaskIcon />}
        <span className="ey-report-title">{heading}</span>
        {(log.pending || !!log.checks?.length) && (
          <span className="ey-proof" data-wait={!!log.pending}>
            检查 · {log.pending ? '待验证' : '已通过'}
          </span>
        )}
        {files.size > 0 && <span>{files.size} 个文件</span>}
        {(diff.added > 0 || diff.removed > 0) && (
          <span className="ey-diff-stat">
            {diff.added > 0 && <b className="ey-add">+{diff.added}</b>}
            {diff.removed > 0 && <b className="ey-del">-{diff.removed}</b>}
          </span>
        )}
        {ctxLabel && <span>上下文 {ctxLabel}</span>}
        {stats?.hit !== undefined && <span>缓存 {stats.hit}%</span>}
        {speed !== undefined && <span>{speed} tok/s</span>}
        {log.elapsed !== undefined && <span>{formatMs(log.elapsed)}</span>}
        {log.state !== 'done' && <span className="ey-paused">已暂停</span>}
        <ChevronDown className="ey-report-caret" />
      </summary>
      <section tabIndex={0} aria-label="任务步骤">
        {log.folder && (
          <div className="ey-report-head">
            <strong>
              <FolderOpen />
              <span>{log.folder}</span>
            </strong>
          </div>
        )}
        {turn.lead &&
          unlinkedCommentary.map((line, i) => (
            <div key={`note:${i + 1}:${line}`} className="ey-report-say">
              <span>{line}</span>
            </div>
          ))}
        {showPlan && (
          <PlanCard
            plan={log.plan}
            done={log.done}
            statuses={log.planStatuses}
            phases={log.planPhases}
            goal={log.planGoal}
          />
        )}
        {log.crew?.map((r) => (
          <details key={r.name} className="ey-sub-card">
            <summary>
              <GitBranch />
              <span>
                {r.name} · {r.state}
              </span>
              <small>{r.steps} 步</small>
              <ChevronRight className="ey-step-caret" />
            </summary>
            <p>{r.report}</p>
          </details>
        ))}
        {log.handoff && (
          <details className="ey-sub-card">
            <summary>
              <Compass />
              <span>调研交接</span>
              <ChevronRight className="ey-step-caret" />
            </summary>
            <p>{log.handoff}</p>
          </details>
        )}
        {standaloneChecks.map((r, i) => (
          <div key={`check:${i + 1}:${r.command}`} className="ey-step-row" data-failed={!r.passed || undefined}>
            <SquareTerminal />
            <span className="ey-step-label">
              <code className="ey-target">{r.command}</code>
            </span>
            <span className="ey-step-meta">
              <small>
                {r.stopped && '停止'}
                {!r.stopped && (r.passed ? '通过' : '未通过')}
              </small>
              <small className="ey-ms">{formatMs(r.ms)}</small>
            </span>
          </div>
        ))}
        <div className="ey-timeline">
          {timeline.map((entry) => {
            if (entry.type === 'batch') {
              return (
                <details key={entry.key} className="ey-batch-group" data-failed={entry.failed || undefined}>
                  <summary className="ey-step-row" data-failed={entry.failed || undefined}>
                    <FolderOpen />
                    <span className="ey-step-label">
                      <em className="ey-verb">并读</em> <code className="ey-target">{entry.events.length} 个文件</code>
                    </span>
                    <span className="ey-step-meta">
                      {entry.ms > 0 && <small className="ey-ms">{formatMs(entry.ms)}</small>}
                      <ChevronRight className="ey-step-caret" aria-hidden="true" />
                    </span>
                  </summary>
                  <div className="ey-batch-list">
                    {entry.events.map((child, idx) => (
                      <StepRow key={child.id || idx} event={child} expandable />
                    ))}
                  </div>
                </details>
              )
            }
            const note = entry.event.note && entry.event.note !== lastNote ? entry.event.note : ''
            if (note) lastNote = note
            return (
              <div key={entry.key} className="ey-timeline-item">
                {note && <div className="ey-step-note">{note}</div>}
                <StepRow event={entry.event} expandable />
              </div>
            )
          })}
        </div>
        {hasNotes && (
          <div className="ey-notes-group">
            {[...log.notes, ...log.checkpoints].map((n, i) => (
              <details key={`${i + 1}:${n}`} className="ey-sub-card">
                <summary>
                  <BookOpen />
                  <span>{i < log.notes.length ? '已记住约定' : '阶段进度摘要'}</span>
                  <ChevronRight className="ey-step-caret" />
                </summary>
                <p>{n}</p>
              </details>
            ))}
          </div>
        )}
        {metaParts.length > 0 && (
          <div
            className="ey-report-meta"
            title={stats ? `累计输入 ${stats.input.toLocaleString()} · 输出 ${stats.output.toLocaleString()}` : undefined}
          >
            {metaParts.join(' · ')}
          </div>
        )}
      </section>
    </details>
  )
}
