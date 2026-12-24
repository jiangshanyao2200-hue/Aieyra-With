import {
  ArrowUp,
  AtSign,
  Check,
  FileText,
  Film,
  HelpCircle,
  Image as ImageIcon,
  LoaderCircle,
  Paperclip,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
  Square,
  Workflow,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { workFeedback, type Board, type ChatEntry, type ImageContainer, type PromptTemplate, type ToolTrace, type TurnMeta, type Work } from './works'
import type { WorkspaceLiveDraft, WorkspaceLiveStats } from './workspace-agent'
import { WorkspaceModelBar, type ModelBarProps } from './workspace-chat-settings'
import { useAnimatedOpen } from './use-animated-open'
import type { AskUserAnswer, AskUserRequest } from './workspace-tools'
import { AskUserCard } from './workspace/ask-user-card'
import type { ImageQueueSnapshot } from './workspace/image-jobs'
import { MarkdownView } from './workspace/markdown-view'
import { MentionPopover, type MentionOption } from './workspace/mentions'

type Props = {
  board: Board
  works: Work[]
  containers: ImageContainer[]
  refs: Work[]
  panel: boolean
  settings: boolean
  locked: boolean
  busy: boolean
  job: string
  dirty: boolean
  saveError: string
  width: number
  active: boolean
  models: ModelBarProps
  liveText: string
  liveTools: ToolTrace[]
  liveDraft?: WorkspaceLiveDraft
  liveStats?: WorkspaceLiveStats
  imageQueue?: ImageQueueSnapshot
  pendingAsk?: AskUserRequest
  onAnswerAsk: (answer: AskUserAnswer) => void
  onCancelImageJob?: (jobId: string) => void
  onCancelAllImageJobs?: () => void
  onStopContinuous?: () => void
  pick: number | null
  cursor: number
  mentionOptions: MentionOption[]
  scopedContainer?: ImageContainer
  composerRef: RefObject<HTMLTextAreaElement | null>
  onTogglePanel: () => void
  onToggleSettings: () => void
  onOpenGlobalProviders: () => void
  onClearDialogue: () => void
  onType: (text: string) => void
  onQuote: (w: Work) => void
  onUnquote: (w: Work) => void
  onEnterMentionContainer: (c: ImageContainer) => void
  onBackMentionRoot: () => void
  onSelectMentionContainer: (c: ImageContainer) => void
  onSelectMentionTemplate: (t: PromptTemplate) => void
  onMention: () => void
  onAttachKind: (kind: 'image' | 'file' | 'video') => void
  onSend: () => void
  onStop: () => void
  onCursor: (n: number) => void
  onFocusWork: (id: string) => void
  onOpenWork: (id: string) => void
  onResizeWidth: (width: number) => void
}

function ToolCard({
  trace,
  works,
  onFocusWork,
  onOpenWork,
}: {
  trace: ToolTrace
  works: Work[]
  onFocusWork: (id: string) => void
  onOpenWork: (id: string) => void
}) {
  const linked = (trace.workIds ?? [])
    .map((id) => works.find((w) => w.id === id))
    .filter((w): w is Work => !!w)
  const isImage =
    trace.name === 'image_gen' ||
    trace.name === 'image_batch_workflow' ||
    trace.name === 'view_canvas_image' ||
    trace.name === 'view_canvas_overview'
  const Icon =
    trace.name === 'ask_user'
      ? HelpCircle
      : trace.name === 'image_batch_workflow'
        ? Workflow
        : isImage
          ? ImageIcon
          : FileText
  return (
    <div className="ws-tool-card" data-status={trace.status}>
      <div className="ws-tool-head">
        {trace.status === 'running' ? <LoaderCircle className="spin" /> : <Icon />}
        <span className="ws-tool-title">{trace.summary || trace.brief}</span>
        {trace.status === 'done' && <Check className="ws-tool-ok" />}
      </div>
      {trace.meta && <small className="ws-tool-meta">{trace.meta}</small>}
      {linked.length > 0 && (
        <div className="ws-tool-links">
          {linked.map((w) => {
            const thumb = w.kind === 'image' ? w.images.find((s) => s.src)?.src : undefined
            return (
              <button
                key={w.id}
                type="button"
                className="ws-tool-chip"
                onClick={() => {
                  onFocusWork(w.id)
                  onOpenWork(w.id)
                }}
              >
                {thumb ? <img src={thumb} alt={w.title} /> : <FileText />}
                <span>
                  <b>{w.code}</b> {w.title}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function formatCompactCtx(n?: number): string {
  if (!n || !Number.isFinite(n)) return ''
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 100_000) return `${Math.round(n / 1000)}K`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(Math.round(n))
}

function formatContextPct(context?: number, budget?: number): string {
  if (!context || !Number.isFinite(context)) return ''
  const cap = budget && Number.isFinite(budget) && budget > 0 ? budget : 32_768
  const pct = Math.min(100, Math.max(1, Math.round((context / cap) * 100)))
  return `上下文 ${pct}%`
}

function formatDurationSec(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return ''
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`
  const sec = ms / 1000
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m${Math.round(sec % 60)}s`
}

function TurnMetaFooter({ meta, budget }: { meta?: TurnMeta; budget?: number }) {
  if (!meta) return null
  const parts = [
    formatDurationSec(meta.elapsedMs),
    formatContextPct(meta.context, budget),
    meta.cacheHit !== undefined ? `缓存 ${meta.cacheHit}%` : '',
    meta.tokPerSec ? `${meta.tokPerSec} tok/s` : '',
  ].filter(Boolean)
  if (!parts.length) return null
  const tipParts = [
    meta.context ? `上下文 ${formatCompactCtx(meta.context)}` : '',
    meta.requestId ? `请求号 ${meta.requestId}` : '',
  ].filter(Boolean)
  return (
    <div className="ws-turn-meta" title={tipParts.join(' · ') || undefined}>
      {parts.join(' · ')}
    </div>
  )
}

function LiveStatusBlock({
  job,
  liveDraft,
  liveStats,
  budget,
}: {
  job: string
  liveDraft?: WorkspaceLiveDraft
  liveStats?: WorkspaceLiveStats
  budget?: number
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(t)
  }, [])
  const elapsedSec = liveStats?.startedAt ? Math.max(0, (now - liveStats.startedAt) / 1000) : 0
  const rawJob = job || '正在发送请求…'
  const displayJob =
    !liveDraft && elapsedSec >= 3 && rawJob === '正在发送请求…'
      ? '已发送请求，等待模型响应…'
      : !liveDraft && elapsedSec >= 3 && rawJob === '已收到响应，等待首包…'
        ? '上游已连接，等待模型输出…'
        : rawJob
  const metricParts = [
    formatContextPct(liveStats?.context, budget),
    liveStats?.cacheHit !== undefined ? `缓存 ${liveStats.cacheHit}%` : '',
    liveStats?.tokPerSec ? `${liveStats.tokPerSec} tok/s` : '',
  ].filter(Boolean)

  return (
    <div className="ws-live-status">
      <p className="busy">
        <LoaderCircle />
        <span className="ws-busy-label">{displayJob}</span>
        {liveStats?.startedAt ? (
          <time className="ws-live-timer" aria-label="已用时间">
            {elapsedSec < 60
              ? `${elapsedSec.toFixed(1)}s`
              : `${Math.floor(elapsedSec / 60)}:${String(Math.floor(elapsedSec % 60)).padStart(2, '0')}`}
          </time>
        ) : null}
      </p>
      {liveDraft && (
        <div className="ws-live-prep">
          <div className="ws-live-prep-head">
            <span>{liveDraft.label}</span>
            {liveDraft.chars > 0 && <small>{liveDraft.chars} 字</small>}
          </div>
          {liveDraft.preview && <p className="ws-live-prep-text">{liveDraft.preview}</p>}
        </div>
      )}
      {metricParts.length > 0 && <div className="ws-live-metrics">{metricParts.join(' · ')}</div>}
    </div>
  )
}

function DrawingTimelineNode({
  queue,
  onCancelJob,
  onCancelAll,
  onStopContinuous,
  onFocusWork,
}: {
  queue?: ImageQueueSnapshot
  onCancelJob?: (jobId: string) => void
  onCancelAll?: () => void
  onStopContinuous?: () => void
  onFocusWork: (id: string) => void
}) {
  const [now, setNow] = useState(() => Date.now())
  const activeJobs = queue?.jobs.filter((j) => j.status === 'running' || j.status === 'queued') ?? []
  const show = activeJobs.length > 0 || !!queue?.continuous?.active
  useEffect(() => {
    if (!show) return
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(t)
  }, [show])
  if (!show || !queue) return null

  const earliestStart = activeJobs.reduce(
    (min, j) => Math.min(min, j.startedAt ?? j.createdAt),
    Number.POSITIVE_INFINITY
  )
  const elapsedSec =
    Number.isFinite(earliestStart) && earliestStart > 0 ? Math.max(0, (now - earliestStart) / 1000) : 0
  const heading =
    activeJobs.length > 0
      ? queue.totalInWave > 1
        ? `正在生图 ${queue.completedInWave}/${queue.totalInWave}`
        : '正在生图'
      : '持续生图待命'

  return (
    <div className="film-message timeline-node assistant ws-drawing-node" role="status" aria-label="正在生图">
      <span className="tl-dot drawing" aria-hidden="true" />
      <div className="tl-body">
        <div className="ws-drawing-head">
          <span className="ws-drawing-title">
            {activeJobs.length > 0 && <LoaderCircle className="spin" />}
            <strong>{heading}</strong>
            {activeJobs.length > 0 && <time>{elapsedSec.toFixed(0)}s</time>}
          </span>
          <div className="ws-drawing-actions">
            {queue.continuous?.active && (
              <button
                type="button"
                className="ws-drawing-btn accent"
                onClick={onStopContinuous}
                title={`当前持续生图第 ${queue.continuous.wave}/${queue.continuous.maxWaves} 轮，点击停止续画`}
              >
                停止续画 ({queue.continuous.wave}/{queue.continuous.maxWaves})
              </button>
            )}
            {activeJobs.length > 0 && (
              <button
                type="button"
                className="ws-drawing-btn danger"
                aria-label="停止生图"
                onClick={onCancelAll}
              >
                停止生图
              </button>
            )}
          </div>
        </div>
        {activeJobs.length > 0 && (
          <div className="ws-drawing-jobs">
            {activeJobs.slice(0, 6).map((j) => (
              <span key={j.id} className="ws-drawing-chip" data-status={j.status}>
                <button
                  type="button"
                  className="ws-drawing-focus"
                  onClick={() => onFocusWork(j.containerId ?? j.workId)}
                  title={`${j.workCode} · ${j.title}`}
                >
                  <b>{j.workCode}</b>
                  <span>{j.title}</span>
                </button>
                <button
                  type="button"
                  className="ws-drawing-x"
                  aria-label={`取消 ${j.workCode}`}
                  title="取消这张"
                  onClick={() => onCancelJob?.(j.id)}
                >
                  <X />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function TimelineMessage({
  entry,
  works,
  budget,
  onFocusWork,
  onOpenWork,
}: {
  entry: ChatEntry
  works: Work[]
  budget?: number
  onFocusWork: (id: string) => void
  onOpenWork: (id: string) => void
}) {
  if (entry.systemCallback) {
    return (
      <div className="film-message timeline-node user ws-sys-callback">
        <span className="tl-dot callback" aria-hidden="true" />
        <div className="tl-body">
          <div className="ws-sys-callback-pill">
            <ImageIcon />
            <span>{entry.content}</span>
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className={`film-message timeline-node ${entry.role}`}>
      <span className="tl-dot" aria-hidden="true" />
      <div className="tl-body">
        {entry.role === 'assistant' && (
          <b>
            <Sparkles />
            Eyra
          </b>
        )}
        {entry.role === 'user' && !!entry.refs?.length && (
          <div className="msg-refs">
            {entry.refs.map((r) => (
              <span key={r.code}>@{r.code} {r.title}</span>
            ))}
          </div>
        )}
        {!!entry.tools?.length && (
          <div className="ws-tools">
            {entry.tools.map((t) => (
              <ToolCard
                key={t.id}
                trace={t}
                works={works}
                onFocusWork={onFocusWork}
                onOpenWork={onOpenWork}
              />
            ))}
          </div>
        )}
        {entry.content &&
          (entry.role === 'assistant' ? (
            <MarkdownView text={entry.content} className="ws-chat-md" />
          ) : (
            <p>{entry.content}</p>
          ))}
        {entry.role === 'assistant' && <TurnMetaFooter meta={entry.meta} budget={budget} />}
      </div>
    </div>
  )
}

function ChatFeed(p: {
  board: Board
  works: Work[]
  containers: ImageContainer[]
  budget?: number
  busy: boolean
  job: string
  liveText: string
  liveTools: ToolTrace[]
  liveDraft?: WorkspaceLiveDraft
  liveStats?: WorkspaceLiveStats
  imageQueue?: ImageQueueSnapshot
  pendingAsk?: AskUserRequest
  onAnswerAsk: (answer: AskUserAnswer) => void
  onCancelImageJob?: (jobId: string) => void
  onCancelAllImageJobs?: () => void
  onStopContinuous?: () => void
  chatRef: RefObject<HTMLDivElement | null>
  onFocusWork: (id: string) => void
  onOpenWork: (id: string) => void
}) {
  const hasDrawing =
    (p.imageQueue?.activeCount ?? 0) > 0 || !!p.imageQueue?.continuous?.active
  return (
    <div role="log" className="agent-log timeline" ref={p.chatRef}>
      {!p.board.dialogue.length && !p.busy && !hasDrawing ? (
        <div className="agent-hello">
          <h2>您好，设计师。</h2>
          <p>您现在可以开始工作了</p>
        </div>
      ) : (
        <div className="tl-track">
          {p.board.dialogue.map((entry) => (
            <TimelineMessage
              key={entry.id}
              entry={entry}
              works={p.works}
              budget={p.budget}
              onFocusWork={p.onFocusWork}
              onOpenWork={p.onOpenWork}
            />
          ))}
          {hasDrawing && (
            <DrawingTimelineNode
              queue={p.imageQueue}
              onCancelJob={p.onCancelImageJob}
              onCancelAll={p.onCancelAllImageJobs}
              onStopContinuous={p.onStopContinuous}
              onFocusWork={p.onFocusWork}
            />
          )}
          {p.busy && (
            <div className="film-message timeline-node assistant live">
              <span className="tl-dot live" aria-hidden="true" />
              <div className="tl-body">
                <b>
                  <Sparkles />
                  Eyra
                </b>
                {!!p.liveTools.length && (
                  <div className="ws-tools">
                    {p.liveTools.map((t) => (
                      <ToolCard
                        key={t.id}
                        trace={t}
                        works={p.works}
                        onFocusWork={p.onFocusWork}
                        onOpenWork={p.onOpenWork}
                      />
                    ))}
                  </div>
                )}
                {p.liveText && <MarkdownView text={p.liveText} live className="ws-chat-md" />}
                {p.pendingAsk ? (
                  <AskUserCard
                    request={p.pendingAsk}
                    works={p.works}
                    containers={p.containers}
                    onFocusWork={p.onFocusWork}
                    onSubmit={p.onAnswerAsk}
                  />
                ) : (
                  <LiveStatusBlock
                    job={p.job}
                    liveDraft={p.liveDraft}
                    liveStats={p.liveStats}
                    budget={p.budget}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function WorkspaceChat(props: Props) {
  const chatRef = useRef<HTMLDivElement>(null)
  const attachMenuRef = useRef<HTMLDivElement>(null)
  const [resizing, setResizing] = useState(false)
  const [composerH, setComposerH] = useState(76)
  const [attachOpen, setAttachOpen] = useState(false)
  const { rendered: attachRendered, closing: attachClosing } = useAnimatedOpen(attachOpen, 140)
  const panelLabel = props.panel ? '收起 Agent' : '展开 Agent'

  useEffect(() => {
    if (!props.active || !props.panel || props.busy) setAttachOpen(false)
  }, [props.active, props.panel, props.busy])

  useEffect(() => {
    if (!attachOpen) return
    const ctrl = new AbortController()
    const dismiss = () => setAttachOpen(false)
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target instanceof Node && !attachMenuRef.current?.contains(e.target)) dismiss()
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) {
          e.preventDefault()
          e.stopImmediatePropagation()
          dismiss()
        }
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.target instanceof Node && !attachMenuRef.current?.contains(e.target)) dismiss()
      },
      { signal: ctrl.signal, capture: true, passive: true }
    )
    window.addEventListener('blur', dismiss, { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [attachOpen])

  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight
  }, [
    props.board.dialogue,
    props.liveText,
    props.liveTools,
    props.liveDraft,
    props.pendingAsk,
    props.job,
    props.panel,
    props.imageQueue?.activeCount,
  ])

  useEffect(() => {
    document.querySelector('.mentions [aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [props.cursor, props.pick])

  const resizeCleanup = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => resizeCleanup.current?.(), [])

  function startResizeWidth(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.preventDefault()
    resizeCleanup.current?.()
    const startX = e.clientX
    const startWidth = props.width
    setResizing(true)
    const onMove = (ev: PointerEvent) => {
      props.onResizeWidth(Math.max(300, Math.min(580, startWidth - (ev.clientX - startX))))
    }
    const onUp = () => {
      setResizing(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      resizeCleanup.current = undefined
    }
    resizeCleanup.current = onUp
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
  }

  function startResizeComposer(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return
    e.preventDefault()
    resizeCleanup.current?.()
    const startY = e.clientY
    const startH = composerH
    const onMove = (ev: PointerEvent) => {
      setComposerH(Math.max(46, Math.min(280, startH - (ev.clientY - startY))))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      resizeCleanup.current = undefined
    }
    resizeCleanup.current = onUp
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (props.pick !== null && props.mentionOptions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const len = props.mentionOptions.length
        props.onCursor((props.cursor + (e.key === 'ArrowDown' ? 1 : -1) + len) % len)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const chosen = props.mentionOptions[props.cursor]
        if (!chosen) return
        if (chosen.kind === 'container') props.onEnterMentionContainer(chosen.container)
        else if (chosen.kind === 'template') props.onSelectMentionTemplate(chosen.template)
        else props.onQuote(chosen.work)
        return
      }
      if (e.key === 'ArrowLeft' && props.scopedContainer) {
        e.preventDefault()
        props.onBackMentionRoot()
        return
      }
    }
    if (e.key === 'Backspace' && !props.board.draft && props.refs.length) {
      props.onUnquote(props.refs[props.refs.length - 1])
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      props.onSend()
    }
  }

  return (
    <>
      <div className="canvas-controls" role="group" aria-label="侧栏控制">
        <button
          type="button"
          title={panelLabel}
          aria-label={panelLabel}
          aria-controls="workspace-agent"
          aria-expanded={props.panel}
          disabled={props.locked}
          onClick={props.onTogglePanel}
        >
          {props.panel ? <PanelRightClose /> : <PanelRightOpen />}
        </button>
      </div>

      <aside
        id="workspace-agent"
        className={`film-agent right-side${resizing ? ' resizing' : ''}`}
        aria-label="创作 Agent"
        inert={!props.panel}
        aria-hidden={!props.panel}
      >
        <div className="rail-resizer" aria-hidden="true" onPointerDown={startResizeWidth} />
        <ChatFeed
          board={props.board}
          works={props.works}
          containers={props.containers}
          budget={props.models.preferences.budget}
          busy={props.busy}
          job={props.job}
          liveText={props.liveText}
          liveTools={props.liveTools}
          liveDraft={props.liveDraft}
          liveStats={props.liveStats}
          imageQueue={props.imageQueue}
          pendingAsk={props.pendingAsk}
          onAnswerAsk={props.onAnswerAsk}
          onCancelImageJob={props.onCancelImageJob}
          onCancelAllImageJobs={props.onCancelAllImageJobs}
          onStopContinuous={props.onStopContinuous}
          chatRef={chatRef}
          onFocusWork={props.onFocusWork}
          onOpenWork={props.onOpenWork}
        />

        <div className="chat-composer slim-dock">
          <div
            className="composer-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖动调整输入框高度"
            title="上下拖动拉开输入框，双击重置"
            onPointerDown={startResizeComposer}
            onDoubleClick={() => setComposerH(76)}
          >
            <span />
          </div>

          {props.pick !== null && (
            <MentionPopover
              options={props.mentionOptions}
              cursor={props.cursor}
              scopedContainer={props.scopedContainer}
              hasAnyWorks={props.works.length > 0 || (props.board.containers?.length ?? 0) > 0}
              onBackToRoot={props.onBackMentionRoot}
              onEnterContainer={props.onEnterMentionContainer}
              onSelectContainer={props.onSelectMentionContainer}
              onSelectTemplate={props.onSelectMentionTemplate}
              onSelectWork={props.onQuote}
            />
          )}

          {props.refs.length > 0 && (
            <div className="attached" aria-label="已引用作品">
              {props.refs.map((w) => {
                const fb = workFeedback(w)
                return (
                  <button
                    key={w.id}
                    type="button"
                    disabled={props.busy}
                    aria-label={'取消引用 ' + w.title}
                    onClick={() => props.onUnquote(w)}
                  >
                    <AtSign />
                    <span>
                      {w.code} · {w.title}
                      {fb?.grade ? ` (${fb.grade})` : ''}
                    </span>
                    <X />
                  </button>
                )
              })}
            </div>
          )}

          <textarea
            aria-label="与创作 Agent 对话"
            ref={props.composerRef}
            style={{ height: `${composerH}px` }}
            disabled={props.busy}
            maxLength={3500}
            value={props.board.draft}
            placeholder={
              props.refs.length
                ? '说说怎么改，或用 @ 指定多张图…'
                : '告诉 Eyra 你的想法，或输入 @ 引用作品…'
            }
            onChange={(e) => props.onType(e.target.value)}
            onKeyDown={handleKeyDown}
          />

          <footer className="composer-bar">
            <WorkspaceModelBar
              {...props.models}
              active={props.active && props.panel}
              busy={props.busy || props.locked}
              settings={props.settings}
              hasDialogue={props.board.dialogue.length > 0}
              onToggleSettings={props.onToggleSettings}
              onOpenGlobalProviders={props.onOpenGlobalProviders}
              onClearDialogue={props.onClearDialogue}
            />
            <div className="ws-attach-wrap" ref={attachMenuRef}>
              <button
                type="button"
                disabled={props.busy}
                aria-label="添加素材"
                aria-expanded={attachOpen}
                title="上传图片、文件或视频"
                onClick={() => setAttachOpen((v) => !v)}
              >
                <Paperclip />
              </button>
              {attachRendered && (
                <div
                  className="ws-attach-pop"
                  data-state={attachClosing ? 'closing' : 'open'}
                  role="menu"
                  aria-label="上传素材类型"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachOpen(false)
                      props.onAttachKind('image')
                    }}
                  >
                    <ImageIcon />
                    <span>上传图片</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachOpen(false)
                      props.onAttachKind('file')
                    }}
                  >
                    <FileText />
                    <span>上传文件</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachOpen(false)
                      props.onAttachKind('video')
                    }}
                  >
                    <Film />
                    <span>上传视频</span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={props.busy}
              aria-label="引用画布作品"
              title="引用容器、模板或图片（@）"
              onClick={props.onMention}
            >
              <AtSign />
            </button>
            <small>{props.dirty ? '保存中' : props.saveError ? '保存失败' : ''}</small>
            {props.busy ? (
              <button
                type="button"
                className="film-primary"
                aria-label="停止任务"
                title="停止"
                onClick={props.onStop}
              >
                <Square />
              </button>
            ) : (
              <button
                type="button"
                className="film-primary"
                aria-label="发送给 Agent"
                title="发送 · Enter"
                disabled={!props.board.draft.trim()}
                onClick={props.onSend}
              >
                <ArrowUp />
              </button>
            )}
          </footer>
        </div>
      </aside>
    </>
  )
}
