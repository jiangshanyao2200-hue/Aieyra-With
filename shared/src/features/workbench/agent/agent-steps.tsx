import {
  AlertCircle,
  Archive,
  BookOpen,
  Check,
  ChevronRight,
  Circle,
  Compass,
  FileCode2,
  FilePenLine,
  FilePlus,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  Image as ImageIcon,
  ListChecks,
  LoaderCircle,
  Search,
  Sparkles,
  SquareTerminal,
} from 'lucide-react'
import {
  formatMs,
  hasStepDetails,
  splitEventName,
  tailPreview,
  type Event,
  type PlanItemStatus,
  type PlanPhase,
  type ToolDiff,
} from './agent-ledger'

const iconByKind: Record<string, typeof FileCode2> = {
  survey: FolderOpen,
  list: FolderOpen,
  read: FileText,
  find: Search,
  write: FilePlus,
  edit: FilePenLine,
  plan: ListChecks,
  check: SquareTerminal,
  terminal: SquareTerminal,
  memory: BookOpen,
  recall: BookOpen,
  compact: Archive,
  search: Globe,
  read_url: Globe,
  read_tab: Globe,
  preview: FileCode2,
  view_image: ImageIcon,
  generate: Sparkles,
  delegate: GitBranch,
  protocol: Sparkles,
}

export function StepIcon({ kind, guide, ok }: { kind: string; guide: boolean; ok?: boolean }) {
  if (ok === undefined) return <LoaderCircle className="ey-spin" />
  if (ok === false) return <AlertCircle />
  if (guide) return <Compass />
  const Icon = iconByKind[kind] || FileCode2
  return <Icon />
}

function StepLabel({ event }: { event: Event }) {
  const { verb, target } = splitEventName(event.name)
  if (!target) {
    return (
      <span className="ey-step-label" title={event.name}>
        <em className="ey-verb">{verb}</em>
      </span>
    )
  }
  return (
    <span className="ey-step-label" title={event.name}>
      <em className="ey-verb">{verb}</em> <code className="ey-target">{target}</code>
    </span>
  )
}

function StepMeta({ event }: { event: Event }) {
  return (
    <span className="ey-step-meta">
      {event.diff && (event.diff.added > 0 || event.diff.removed > 0) ? (
        <small className="ey-diff-stat" aria-label={`新增 ${event.diff.added} 行，删除 ${event.diff.removed} 行`}>
          {event.diff.added > 0 && <b className="ey-add">+{event.diff.added}</b>}
          {event.diff.removed > 0 && <b className="ey-del">-{event.diff.removed}</b>}
        </small>
      ) : (
        event.detail && <small className="ey-detail">{event.detail}</small>
      )}
      {event.ms !== undefined && <small className="ey-ms">{formatMs(event.ms)}</small>}
      {event.ok === true && <Check aria-label="完成" className="ey-ok" />}
    </span>
  )
}

function DiffBlock({ diff }: { diff: ToolDiff }) {
  const oldLines = diff.before ? diff.before.split(/\r?\n/) : []
  const newLines = diff.after ? diff.after.split(/\r?\n/) : []
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  const leadCtx = start > 0 ? oldLines.slice(Math.max(0, start - 1), start) : []
  const removed = oldLines.slice(start, oldEnd).slice(0, 14)
  const added = newLines.slice(start, newEnd).slice(0, 14)
  const tailCtx = oldEnd < oldLines.length ? oldLines.slice(oldEnd, Math.min(oldLines.length, oldEnd + 1)) : []
  return (
    <div className="ey-diff-block" aria-label="改动对比">
      {leadCtx.map((line, i) => (
        <div key={`lc:${start - 1 + i}:${line}`} className="ey-diff-line ey-diff-ctx">
          <span> </span>
          <code>{line || ' '}</code>
        </div>
      ))}
      {removed.map((line, i) => (
        <div key={`r:${start + i}:${line}`} className="ey-diff-line ey-diff-del">
          <span>-</span>
          <code>{line || ' '}</code>
        </div>
      ))}
      {added.map((line, i) => (
        <div key={`a:${start + i}:${line}`} className="ey-diff-line ey-diff-add">
          <span>+</span>
          <code>{line || ' '}</code>
        </div>
      ))}
      {tailCtx.map((line, i) => (
        <div key={`tc:${oldEnd + i}:${line}`} className="ey-diff-line ey-diff-ctx">
          <span> </span>
          <code>{line || ' '}</code>
        </div>
      ))}
    </div>
  )
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./u, '')
  } catch {
    return url
  }
}

export function ToolDetailBody({ event }: { event: Event }) {
  return (
    <div className="ey-step-body">
      {event.command && (
        <div className="ey-cli-cmd">
          <code>$ {event.command}</code>
        </div>
      )}
      {event.error && <div className="ey-cli-err">{event.error}</div>}
      {event.diff && <DiffBlock diff={event.diff} />}
      {event.output && <pre className="ey-cli-output">{event.output}</pre>}
      {!!event.sources?.length && (
        <ul className="ey-cli-sources">
          {event.sources.map((url) => (
            <li key={url}>
              <b>{hostOf(url)}</b>
              <span>{url}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function StepRow({ event, expandable = false }: { event: Event; expandable?: boolean }) {
  const failed = event.ok === false || undefined
  const running = event.ok === undefined || undefined
  const liveStdout = running && event.output ? tailPreview(event.output, 4, 380) : ''
  if (expandable && hasStepDetails(event)) {
    return (
      <details className="ey-step-disclosure" data-failed={failed}>
        <summary className="ey-step-row" data-failed={failed} data-running={running}>
          <StepIcon kind={event.kind} guide={event.guide} ok={event.ok} />
          <StepLabel event={event} />
          <StepMeta event={event} />
          <ChevronRight className="ey-step-caret" aria-hidden="true" />
        </summary>
        <ToolDetailBody event={event} />
      </details>
    )
  }
  return (
    <div className="ey-step-live-wrap">
      <div className="ey-step-row" data-failed={failed} data-running={running}>
        <StepIcon kind={event.kind} guide={event.guide} ok={event.ok} />
        <StepLabel event={event} />
        {event.error && !expandable && <small className="ey-row-err">{event.error}</small>}
        <StepMeta event={event} />
      </div>
      {liveStdout && <pre className="ey-live-stdout">{liveStdout}</pre>}
    </div>
  )
}

const stateMap = { completed: 'done', in_progress: 'active', blocked: 'blocked', pending: 'pending' } as const

function PlanStatusIcon({ state }: { state: 'done' | 'active' | 'blocked' | 'pending' }) {
  if (state === 'done') return <Check />
  if (state === 'active') return <LoaderCircle className="ey-spin" />
  if (state === 'blocked') return <AlertCircle />
  return <Circle />
}

export function PlanCard({
  plan,
  done,
  statuses,
  phases,
  goal,
  defaultOpen = false,
}: {
  plan: string[]
  done: number
  statuses?: PlanItemStatus[]
  phases?: PlanPhase[]
  goal?: string
  defaultOpen?: boolean
}) {
  if (phases?.length) {
    const allSteps = phases.flatMap((p) => p.steps)
    const total = allSteps.length
    const completed = allSteps.filter((s) => s.status === 'completed').length
    const activePhase = phases.find((p) => p.status === 'in_progress') ?? phases.find((p) => p.status !== 'completed') ?? phases.at(-1) ?? phases[0]
    const activeStep = activePhase?.steps.find((s) => s.status === 'in_progress') ?? activePhase?.steps.find((s) => s.status !== 'completed')
    const percent = total > 0 ? Math.round((completed / total) * 100) : 0
    const summaryText = completed >= total ? '全部阶段已完成' : `${activePhase.title}${activeStep ? ` · ${activeStep.step}` : ''}`
    return (
      <details className="ey-plan-card" open={defaultOpen || undefined}>
        <summary className="ey-plan">
          <ListChecks />
          <em className="ey-plan-phase-pill">{activePhase.id}</em>
          <span>{summaryText}</span>
          <small>
            {completed} / {total}
          </small>
          <ChevronRight className="ey-step-caret" aria-hidden="true" />
        </summary>
        <div className="ey-plan-track" aria-hidden="true">
          <i style={{ width: `${percent}%` }} />
        </div>
        <div className="ey-plan-list">
          {goal && <div className="ey-plan-goal">{goal}</div>}
          {phases.map((phase) => {
            const pState = stateMap[phase.status] ?? 'pending'
            const pDone = phase.steps.filter((s) => s.status === 'completed').length
            return (
              <div key={`${phase.id}:${phase.title}`} className="ey-plan-phase" data-state={pState}>
                <div className="ey-plan-phase-head">
                  <PlanStatusIcon state={pState} />
                  <em className="ey-plan-phase-id">{phase.id}</em>
                  <strong>{phase.title}</strong>
                  <small>
                    {pDone}/{phase.steps.length}
                  </small>
                </div>
                <div className="ey-plan-phase-steps">
                  {phase.steps.map((s, idx) => {
                    const sState = stateMap[s.status] ?? 'pending'
                    return (
                      <div key={`${phase.id}:${s.step}:${idx + 1}`} className="ey-plan-item" data-state={sState}>
                        <PlanStatusIcon state={sState} />
                        <span>{s.step}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </details>
    )
  }
  if (!plan.length) return null
  const clamped = Math.min(plan.length, Math.max(0, done))
  const activeIdx = statuses?.findIndex((s) => s === 'in_progress') ?? -1
  const current = (activeIdx >= 0 ? plan[activeIdx] : plan[clamped]) || plan.at(-1)
  const percent = Math.round((clamped / plan.length) * 100)
  return (
    <details className="ey-plan-card" open={defaultOpen || undefined}>
      <summary className="ey-plan">
        <ListChecks />
        <span>{clamped >= plan.length ? '计划已完成' : current}</span>
        <small>
          {clamped} / {plan.length}
        </small>
        <ChevronRight className="ey-step-caret" aria-hidden="true" />
      </summary>
      <div className="ey-plan-track" aria-hidden="true">
        <i style={{ width: `${percent}%` }} />
      </div>
      <div className="ey-plan-list">
        {goal && <div className="ey-plan-goal">{goal}</div>}
        {plan.map((item, i) => {
          const rawState = statuses?.[i]
          const fallback = i === clamped ? 'active' : 'pending'
          const progress = i < clamped ? 'done' : fallback
          const state = rawState ? stateMap[rawState] ?? progress : progress
          return (
            <div key={`${item}:${i + 1}`} className="ey-plan-item" data-state={state}>
              <PlanStatusIcon state={state} />
              <span>{item}</span>
            </div>
          )
        })}
      </div>
    </details>
  )
}
