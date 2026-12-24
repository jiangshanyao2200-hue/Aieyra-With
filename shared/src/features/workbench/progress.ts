import {
  canSearch,
  sizeOptions,
  type Model,
  type Kind,
  type Thread,
} from './session'

export const generationBudget = 360000
export type Operation = '对话' | '构思' | '生图' | '改图' | '压缩' | '润色'
export type Phase =
  | '已发送请求'
  | '上游排队中'
  | '已收到响应'
  | '正在准备回复'
  | '正在连接'
  | '正在思考'
  | '等待正文'
  | '正在回答'
  | '正在搜索'
  | '整理来源'
  | '正在读图'
  | '读取文档'
  | '接收图片'
  | '工具处理中'
  | '接收结果'
  | '等待响应'
export interface Step {
  label: string
  at: number
}
export interface Trace {
  steps: Step[]
  elapsed: number
  requestId?: string
  switched?: string
  sources?: string[]
}
export interface LiveMetrics {
  context?: number
  cacheHit?: number
  tokPerSec?: number
}
export interface Monitor {
  models: Model[]
  operation: Operation
  task: Progress
}

const stageLabels: Partial<Record<Operation, string>> = {
  构思: '正在构思画面',
  生图: '正在生图',
  改图: '正在改图',
  压缩: '压缩中',
  润色: '润色中',
}
/** No prompts, raw tool arguments, provider errors or reasoning deltas enter the trace. */
export class Progress {
  readonly started = Date.now()
  since = this.started
  last = this.started
  private stepTime = this.started
  private listeners = new Set<() => void>()
  private revision = 0
  readonly steps: Step[] = []
  readonly getRevision = () => this.revision
  readonly subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    return () => {
      this.listeners.delete(notify)
    }
  }
  private publish() {
    this.revision++
    for (const call of this.listeners) call()
  }
  phase = '准备请求'
  operation: Operation = '对话'
  model?: Model
  requestId?: string
  switched?: string
  sources: string[] = []
  // Ephemeral only. Exclude provider queries, heartbeats and round counters from snapshots and history.
  searchQuery = ''
  heartbeatAt = 0
  round = 0
  connected = false
  lead = ''
  imagePrompt = ''
  touched = false
  reservedAsset?:number
  plain = false
  photo?: string
  documentName?: string
  sending = false
  chars = 0
  metrics?: LiveMetrics
  // Only set for local tool streams whose payload is not a chat reply.
  outputLabel?: string
  constructor(
    readonly thread: Thread,
    readonly kind: Kind
  ) {}
  begin(model: Model, operation: Operation, phase: Phase, second = false) {
    if (!second) this.since = Date.now()
    this.model = model
    this.requestId = undefined
    this.searchQuery = ''
    this.heartbeatAt = 0
    this.connected = false
    this.operation = operation
    this.sending = true
    this.chars = 0
    this.note(stageLabels[operation] ?? phase, true)
  }
  acknowledge(id: string | null) {
    this.connected = true
    if (id && /^[\w.-]{6,100}$/.test(id)) this.requestId = id
    if (this.phase === '正在连接' || this.phase === '已发送请求') this.note('已收到响应')
    else this.publish()
  }
  note(label: string, force = false) {
    this.last = Date.now()
    this.heartbeatAt = 0
    if (this.phase === label && !force) return
    this.phase = label
    this.stepTime = this.last
    const step = { label, at: Math.max(0, this.last - this.started) }
    if (this.steps.length >= 180) {
      const transientIdx = this.steps.findIndex(
        (s, idx) => idx > 0 && idx < this.steps.length - 16 && ['已收到响应', '正在思考', '正在回答', '正在处理请求'].includes(s.label)
      )
      this.steps.splice(transientIdx > 0 ? transientIdx : 1, 1)
    }
    this.steps.push(step)
    this.publish()
  }
  activity(phase?: Phase, chars = 0) {
    const now = Date.now()
    const wasQuiet = now - this.last >= 8000
    this.last = now
    this.heartbeatAt = 0
    this.chars = chars || this.chars
    if (phase && (this.operation === '对话' || phase === '接收图片')) {
      const prevPhase = this.phase
      this.note(phase === '正在回答' && this.outputLabel ? this.outputLabel : phase)
      if (wasQuiet && this.phase === prevPhase) this.publish()
    } else if (wasQuiet) {
      this.publish()
    }
  }
  heartbeat() {
    const now = Date.now()
    const wasDead = !this.heartbeatAlive(now)
    this.heartbeatAt = now
    if (wasDead) this.publish()
  }
  heartbeatAlive(now: number) {
    return this.heartbeatAt > 0 && now - this.heartbeatAt < 20000
  }
  setRound(round: number) {
    const next = Math.max(0, Math.floor(round))
    if (this.round === next) return
    this.round = next
    this.publish()
  }
  touch() {
    const now = Date.now()
    const wasQuiet = now - this.last >= 8000
    this.last = now
    if (wasQuiet) this.publish()
  }
  stageElapsed(now: number) {
    return Math.max(0, now - this.stepTime)
  }
  query(value: string) {
    if (this.searchQuery === value) return
    this.searchQuery = value
    this.publish()
  }
  found(urls?: string[]) {
    if (urls && urls.length > this.sources.length) {
      this.sources = urls.slice(0, 12)
      this.last = Date.now()
      this.publish()
    }
  }
  switchTo(m: Model) {
    this.switched = m.group
    this.note(`原分组暂不可用，切换至 ${m.group}`)
  }
  setLead(text: string) {
    if (this.lead === text) return
    this.lead = text
    this.publish()
  }
  setMetrics(next?: LiveMetrics) {
    const prev = this.metrics
    if (
      prev?.context === next?.context &&
      prev?.cacheHit === next?.cacheHit &&
      prev?.tokPerSec === next?.tokPerSec
    ) {
      return
    }
    this.metrics = next
    this.publish()
  }
  present(lead: string, prompt: string) {
    this.lead = lead
    this.imagePrompt = prompt
    this.note('提示词已就绪')
  }
  snapshot(): Trace {
    return {
      steps: [...this.steps],
      elapsed: Math.max(0, Date.now() - this.started),
      requestId: this.requestId,
      switched: this.switched,
      sources: this.sources.length ? this.sources : undefined,
    }
  }
}
export type Eligibility = {
  kind: Kind
  model: Model
  effort?: string
  search?: boolean
  picture?: string
  size?: string
}
export function backupModel(request: Eligibility, items: Model[]) {
  const { model, effort, picture, kind, search, size } = request
  const rate = model.multiplier
  if (
    model.external ||
    model.group === 'auto' ||
    rate === undefined ||
    !Number.isFinite(rate) ||
    rate < 0
  ) {
    return
  }
  let choice: Model | undefined
  for (const item of items) {
    const c = item.capabilities
    const r = item.multiplier
    if (
      item.external ||
      item.name !== model.name ||
      item.group === model.group ||
      item.group === 'auto' ||
      !c ||
      r === undefined ||
      !Number.isFinite(r) ||
      r < 0 ||
      r > rate
    ) {
      continue
    }
    if (search && !canSearch(item, !!picture)) continue
    if (picture && !(kind === 'chat' ? c.vision : c.edit)) continue
    if (effort && !c.efforts.includes(effort)) continue
    if (
      kind === 'image' &&
      size &&
      !sizeOptions(item).some(([id]) => id === size)
    ) {
      continue
    }
    if (!choice || r < (choice.multiplier ?? Infinity)) choice = item
  }
  return choice
}
// A wall-clock check on restore covers pages whose timer queue was frozen.
// Keeps the 360s initial/idle wait budget while allowing actively streaming
// long artifacts (such as HTML/code) to finish without false mid-stream aborts.
export function deadline(
  parent: AbortSignal,
  idleMs = generationBudget,
  maxTotalMs = 600000
) {
  const local = new AbortController()
  const started = Date.now()
  const hardEnd = started + Math.max(idleMs, maxTotalMs)
  let idleEnd = started + idleMs
  let why: 'idle' | 'total' | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const expire = (kind: 'idle' | 'total') => {
    if (local.signal.aborted) return
    why = kind
    local.abort(new DOMException(kind === 'total' ? '总耗时达到上限' : '等待响应超时', 'TimeoutError'))
  }

  const schedule = () => {
    clearTimeout(timer)
    if (local.signal.aborted) return
    const now = Date.now()
    const target = Math.min(idleEnd, hardEnd)
    const remaining = target - now
    if (remaining <= 0) {
      expire(hardEnd <= idleEnd ? 'total' : 'idle')
      return
    }
    timer = setTimeout(() => check(), remaining)
  }

  const check = () => {
    const now = Date.now()
    if (now >= hardEnd) expire('total')
    else if (now >= idleEnd) expire('idle')
    else schedule()
  }

  schedule()
  const signal = AbortSignal.any([parent, local.signal])
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pageshow', check)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', check)
  }
  return {
    signal,
    expired: () => local.signal.aborted,
    reason: () => why,
    pulse(nextIdleMs = 180000) {
      if (local.signal.aborted) return
      const next = Math.min(hardEnd, Date.now() + nextIdleMs)
      if (next > idleEnd) {
        idleEnd = next
        schedule()
      }
    },
    close() {
      clearTimeout(timer)
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pageshow', check)
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', check)
      }
    },
  }
}

export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
