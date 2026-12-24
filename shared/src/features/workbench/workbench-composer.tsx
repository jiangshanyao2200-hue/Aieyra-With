import { ArrowUp, FileText, MessageCircle, Plus, Square, WandSparkles, X } from 'lucide-react'
import { type ReactNode, type RefObject } from 'react'
import { Face } from './answer'
import type { Attachment } from './attachments'
import type { Help } from './companion'
import { local as installed } from './local'
import { itemName } from './materials'
import { Mentions } from './mentions'
import type { Progress } from './progress'
import type { Panel } from './run-flow'
import type { Entry, Kind, Model, Settings, Thread, Turn } from './session'
import { ReturnToTask } from './work-status'

export function WorkbenchComposer(props: {
  user: number
  empty: boolean
  phone: boolean
  desktop: boolean
  kind: Kind
  draft: string
  placeholder: string
  stage?: Progress
  onTask: boolean
  finished?: { id: string; message: string }
  thread: Thread
  history: Entry[]
  read: (id: string) => Promise<Thread | undefined>
  role: { name: string; avatar: string }
  drag: boolean
  query?: string
  mention?: { start: number; end: number }
  routingLocked: boolean
  locked: boolean
  busy: boolean
  ready: boolean
  loading: boolean
  syncing: boolean
  processing: boolean
  panel?: Panel
  items: Attachment[]
  queued: Attachment[]
  excerpts: Set<Attachment>
  file?: Attachment
  withPicture: boolean
  reuseRecent: boolean
  agent: boolean
  roomForUpload: boolean
  models: ReactNode
  tools: ReactNode
  catalogError: string
  error: string
  serviceFailure: boolean
  hint?: Help
  warning: string
  limit: boolean
  autoCompact: boolean
  last?: Turn
  settings: Settings
  initial: Partial<Record<Kind, Model>>
  current?: Model
  hasDraft: (k: Kind) => boolean
  input: RefObject<HTMLTextAreaElement | null>
  pickFile: RefObject<HTMLInputElement | null>
  onOpenPanel: (panel: Panel) => void
  onNavigate: (id?: string) => void
  onDismissFinished: () => void
  onMentionAt: (m?: { start: number; end: number }) => void
  onType: (text: string, target?: Kind) => void
  onUpload: (files: File[]) => void
  onAddFiles: (more: Attachment[]) => void
  onRemoveItem: (code?: string) => void
  onViewPhoto: (url: string) => void
  onSkipArt: (text: string) => void
  onStop: () => void
  onRun: () => void
  onOpenUsage: () => void
  onRefreshModels: () => void
  onFail: (msg: string) => void
  onOpenPicker: (k: Kind) => void
  onHintAction: (action: Help['action']) => void
  onDismissHint: () => void
  onReuse: (turn: Turn) => void
}) {
  const {
    user, empty, phone, desktop, kind, draft, placeholder, stage, onTask,
    finished, thread, history, read, role, drag, query, mention, routingLocked, locked, busy, ready, loading,
    syncing, processing, panel, items, excerpts, file, withPicture, reuseRecent, agent, roomForUpload, models,
    tools, catalogError, error, serviceFailure, hint, warning, limit, autoCompact, last, settings,
    initial, current, hasDraft, input, pickFile, onOpenPanel, onNavigate, onDismissFinished, onMentionAt,
    onType, onUpload, onAddFiles, onRemoveItem, onViewPhoto, onSkipArt,
    onStop, onRun, onOpenUsage, onRefreshModels, onFail, onOpenPicker, onHintAction,
    onDismissHint, onReuse,
  } = props
  const budgetHint = desktop && file ? '附件仅本轮使用，查看上下文预算' : '接近对话预算，查看压缩选项'

  return (
    <section className={`dock${empty ? ' empty' : ''}`}>
      {empty && (
        <div className="welcome">
          <button type="button" className="welcome-name" aria-label="编辑角色与记忆" onClick={() => onOpenPanel('companion')}>
            <Face person={role.avatar ? role : undefined} />
            <span className="role-greeting">{role.name}</span>
            <svg viewBox="0 0 34 34" aria-hidden="true">
              <path d="M17 0C18.5 13 21 15.5 34 17C21 18.5 18.5 21 17 34C15.5 21 13 18.5 0 17C13 15.5 15.5 13 17 0Z" />
            </svg>
          </button>
        </div>
      )}
      {stage && !onTask && <ReturnToTask task={stage} go={() => onNavigate(stage.thread.id)} />}
      {!stage && finished && finished.id !== thread.id && (
        <div className="work-finished" role="status">
          <button type="button" onClick={() => onNavigate(finished.id)}>
            {finished.message}　返回会话
          </button>
          <button type="button" aria-label="关闭工作通知" onClick={onDismissFinished}>
            <X />
          </button>
        </div>
      )}
      <div className="composer" data-drag={drag}>
        {drag && (
          <div className="drop-zone">
            <Plus />
            松开以添加参考图或文档
          </div>
        )}
        {query !== undefined && !routingLocked && !panel && (
          <Mentions
            thread={thread}
            history={history}
            read={read}
            query={query}
            dismiss={() => onMentionAt(undefined)}
            fail={onFail}
            select={(chosen) => {
              if (!mention) return
              if (items.length >= 4 || !roomForUpload) {
                onFail('请先移除已有附件。')
                onMentionAt(undefined)
                return
              }
              const before = draft.slice(0, mention.start) + draft.slice(mention.end)
              onType(before)
              onMentionAt(undefined)
              try {
                onAddFiles([chosen])
              } catch (e) {
                onFail(e instanceof Error ? e.message : '加载失败，请稍后重试。')
                return
              }
              onFail('')
              input.current?.focus()
            }}
          />
        )}
        <input
          hidden
          multiple
          ref={pickFile}
          type="file"
          accept={
            `${desktop ? 'image/gif,' : '' 
            }image/jpeg,image/png,image/webp,.txt,text/plain,.pdf,.csv,.tsv,.json,.jsonl,.xlsx,.docx,.ppt,.pptx,.md,.log,.js,.ts,.tsx,.go,.py,.yaml,.yml,.java,.jsx,.sql,.xml,.toml,.cpp,.c,.h,.html,.css,.rs`
          }
          onChange={(e) => {
            onUpload([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        {!!items.length && (
          <div className="materials">
            {items.map((a) => (
              <div className="attached" key={a.code}>
                <b>{a.code}</b>
                {a.kind === 'photo' ? (
                  <button type="button" onClick={() => onViewPhoto(a.url)}>
                    <img src={a.url} alt="参考图" />
                    <span>附图</span>
                  </button>
                ) : (
                  <span title={excerpts.has(a) ? '本次只发送相关片段。需要整份资料时请注明「全文」。' : itemName(a)}>
                    <FileText />
                    {excerpts.has(a) && '片段 · '}
                    {itemName(a)}
                  </span>
                )}
                <button
                  type="button"
                  className="icon"
                  aria-label={`移除附件 ${a.code}`}
                  disabled={processing || locked}
                  onClick={() => onRemoveItem(a.code)}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={input}
          enterKeyHint={phone ? 'enter' : undefined}
          value={draft}
          aria-label="发送消息"
          disabled={locked}
          maxLength={160000}
          rows={1}
          placeholder={stage ? '可以先写下一条…' : placeholder}
          onPaste={(e) => {
            const pasted = e.clipboardData.files[0]
            if (pasted) {
              e.preventDefault()
              onUpload([...e.clipboardData.files])
            }
          }}
          onChange={(e) => {
            const next = e.target.value
            const end = e.currentTarget.selectionStart
            const start = next.lastIndexOf('@', end - 1)
            if (start >= 0 && start < end && !/[a-z\d._+-]/iu.test(next[start - 1] ?? '') && /^[^@\n]{0,42}$/u.test(next.slice(start + 1, end))) {
              onMentionAt({ start, end })
            } else onMentionAt(undefined)
            onType(next)
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !stage &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229 &&
              (!matchMedia('(pointer: coarse)').matches || e.ctrlKey || e.metaKey)
            ) {
              e.preventDefault()
              onRun()
            }
          }}
        />
        {processing && (
          <div role="status" className="file-progress">
            正在读取附件…
          </div>
        )}
        {agent && !routingLocked && (
          <button type="button" className="art-intent" onClick={() => onSkipArt(draft)} title="本次仅发送对话">
            <WandSparkles />
            {role.name} 构思 → {withPicture || reuseRecent ? '改图' : '生图'}　分别计费
            <X />
          </button>
        )}
        <div className="toolfoot">
          {!phone && models}
          <div className="sendrow">
            {installed?.accessory && kind === 'chat' && <installed.accessory user={user} thread={thread} busy={busy} />}
            {!phone && tools}
            <button
              type="button"
              className="icon mini-tool"
              aria-label="上传附件"
              title="图片、PDF、表格、文档或文本　单个 10 MB 以内"
              disabled={routingLocked}
              onClick={() => pickFile.current?.click()}
            >
              <Plus />
            </button>
            {stage && !onTask ? (
              <button type="button" className="send back-to-job" aria-label="查看当前任务" onClick={() => onNavigate(stage.thread.id)}>
                <MessageCircle />
              </button>
            ) : null}
            {(!stage || onTask) &&
              (stage && !syncing ? (
                <button type="button" className="send stop" aria-label="停止生成" onClick={onStop}>
                  <Square />
                </button>
              ) : (
                <button
                  type="button"
                  className="send"
                  aria-label="发送"
                  onMouseDown={(e) => {
                    if (phone && document.activeElement === input.current) e.preventDefault()
                  }}
                  disabled={busy || !draft.trim() || !ready || loading}
                  onClick={onRun}
                >
                  <ArrowUp />
                </button>
              ))}
          </div>
        </div>
      </div>
      {installed?.support && <installed.support user={user} busy={busy} empty={empty && !draft && !file} usage={onOpenUsage} />}
      {catalogError && !panel && (
        <div className="issue" role="alert">
          <span>{catalogError}</span>
          <button type="button" disabled={loading} onClick={onRefreshModels}>
            重试
          </button>
        </div>
      )}
      {!loading && !catalogError && (settings[kind] || initial[kind]) && !current && (
        <button type="button" className="notice" onClick={() => onOpenPanel(kind)}>
          原模型不可用，请重新选择
        </button>
      )}
      {error && !serviceFailure && (
        <div className="issue" role="alert">
          <span>{error}</span>
          {/(?:不支持该图片|不支持改图|生图模型|图片操作|画幅|模型参数)/.test(error) && (
            <button type="button" onClick={() => onOpenPicker(last?.kind === 'image' ? 'image' : kind)}>
              切换模型
            </button>
          )}
          {/(360 秒|用量|连接中断|请求日志)/u.test(error) && (
            <button className="check-usage" type="button" onClick={onOpenUsage}>
              查看用量
            </button>
          )}
          {!loading && (error.includes('模型列表') || error.includes('刷新列表')) && (
            <button type="button" onClick={onRefreshModels}>
              刷新模型
            </button>
          )}
          <button type="button" aria-label="关闭提示" onClick={() => onFail('')}>
            <X />
          </button>
        </div>
      )}
      {hint && (
        <div className="eyra-hint" role="status">
          <Face person={role.avatar ? role : undefined} />
          <span>{hint.message}</span>
          {hint.action !== 'clear' && (
            <button type="button" onClick={() => onHintAction(hint.action)}>
              {hint.label}
            </button>
          )}
          <button type="button" className="icon" aria-label="关闭指引" onClick={onDismissHint}>
            <X />
          </button>
        </div>
      )}
      {warning && (
        <p className="warn" role="status">
          {warning}
        </p>
      )}
      {limit && kind === 'chat' && !busy && (
        <button type="button" className="notice" onClick={() => onOpenPanel('context')}>
          {autoCompact ? '发送时将尝试自动压缩，另行计费' : budgetHint}
        </button>
      )}
      {last?.incomplete && !busy && !file && !hasDraft('chat') && (
        <button type="button" className="notice" onClick={() => onReuse(last)}>
          载入上一次提问
        </button>
      )}
    </section>
  )
}
