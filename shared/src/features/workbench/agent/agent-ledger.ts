import { containsCredential } from '../intents'
import type { JobResult } from '../local'
import { clock, type Progress } from '../progress'
import type { Model, Turn } from '../session'
import type { Evidence } from './aidebug'
import type { Participant } from './crew'
import { peekJsonString } from './intent-loop'
import type { Call, Reply } from './project'

export type ToolDiff = {
  before: string
  after: string
  added: number
  removed: number
}

export type Event = {
  id?: string
  at?: number
  round?: number
  name: string
  path?: string
  kind: string
  guide: boolean
  ok?: boolean
  detail?: string
  ms?: number
  command?: string
  exitCode?: number | null
  output?: string
  diff?: ToolDiff
  query?: string
  url?: string
  sources?: string[]
  note?: string
  batchId?: string
  error?: string
}

export type RoundStat = {
  round?: number
  at?: number
  protocol?: 'responses' | 'chat-tools' | 'chat-json'
  requestId?: string
  ttfbMs?: number
  genMs?: number
  input: number
  output: number
  cached?: number
  ms: number
  tools?: string[]
  retries?: number
}

export type LiveStream = {
  mode?: 'code' | 'cmd' | 'action'
  label: string
  lang: string
  text: string
  beforePreview?: string
  chars: number
  lines: number
}

export type PlanItemStatus = 'pending' | 'in_progress' | 'completed' | 'blocked'

export type PlanPhaseStep = {
  step: string
  status: PlanItemStatus
}

export type PlanPhase = {
  id: string
  title: string
  status: PlanItemStatus
  steps: PlanPhaseStep[]
}

export type Log = {
  runId?: string
  protocol?: 'responses' | 'chat-tools' | 'chat-json'
  modelName?: string
  modelGroup?: string
  crew?: Participant[]
  checks?: Evidence[]
  pending?: boolean
  schema: 'eyra/1'
  dual: boolean
  artifact?: boolean
  folder?: string
  goal?: string
  say?: string
  liveNote?: string
  commentary?: string[]
  events: Event[]
  plan: string[]
  planStatuses?: PlanItemStatus[]
  planPhases?: PlanPhase[]
  planGoal?: string
  done: number
  notes: string[]
  checkpoints: string[]
  handoff?: string
  rounds?: RoundStat[]
  elapsed?: number
  liveStream?: LiveStream
  liveThinking?: string
  state: 'running' | 'paused' | 'done'
}

export const actionLabels: Record<string, string> = {
  preview: '离线预览',
  blocked: '需要补充信息',
  view_image: '查看图片',
  inspect: '读取相关文件',
  apply: '提交相关改动',
  list: '浏览目录',
  find: '查找代码',
  read: '读取',
  plan: '更新计划',
  edit: '修改',
  write: '创建',
  check: '运行检查',
  terminal: '终端',
  compact: '整理进度',
  memory: '记住约定',
  recall: '回看原文',
  search: '查阅资料',
  web_search: '网络检索',
  read_url: '读取网页',
  read_tab: '读取当前标签页',
  mcp: '调用 MCP',
  delegate: '委派子代理',
  protocol: '协议切换',
  handoff: '交接方案',
  finish: '整理结果',
}

export const live = new WeakMap<Progress, Log>()
let liveRevision = 0
let rafPending = false
const liveListeners = new Set<() => void>()

export const subscribeLive = (fn: () => void) => {
  liveListeners.add(fn)
  return () => {
    liveListeners.delete(fn)
  }
}

export const getLiveRevision = () => liveRevision

function flushLiveListeners() {
  rafPending = false
  for (const fn of liveListeners) fn()
}

export function pulseLive(coalesceFrame = false) {
  liveRevision++
  if (!liveListeners.size) return
  if (coalesceFrame && typeof requestAnimationFrame === 'function') {
    if (!rafPending) {
      rafPending = true
      requestAnimationFrame(flushLiveListeners)
    }
    return
  }
  flushLiveListeners()
}

export function cleanText(value: unknown, max = 140) {
  return typeof value === 'string' && !containsCredential(value) ? value.trim().slice(0, max) : ''
}

export function clipText(value: string, max: number) {
  return value.length <= max
    ? value
    : `${value.slice(0, Math.floor(max * 0.38))}\n…\n${value.slice(-Math.floor(max * 0.6))}`
}

export function peekFinishText(raw: string): string | undefined {
  const act = peekJsonString(raw, 'action')
  if (act !== 'finish') return undefined
  const body = peekJsonString(raw, 'text')
  if (!body || body.length < 2 || containsCredential(body)) return undefined
  return body
}

function buildCodeLiveStream(act: string, raw: string, peekClean: (field: string, max: number) => string): LiveStream | undefined {
  const targetPath = peekClean('path', 96)
  const textBody = peekJsonString(raw, 'text')
  const beforeBody = peekJsonString(raw, 'before')
  const afterBody = peekJsonString(raw, 'after')
  const hasEditsArray = /"edits"\s*:\s*\[/.test(raw)
  const body = textBody ?? afterBody
  const isEdit = act === 'edit' || hasEditsArray || (!textBody && (afterBody !== undefined || beforeBody !== undefined))
  if (body && body.length > 12) {
    const safeText = containsCredential(body) ? '（检测到疑似凭据，实时预览已隐藏）' : tailPreview(body, 48, 5200)
    const safeBefore =
      isEdit && beforeBody && !containsCredential(beforeBody) ? tailPreview(beforeBody, 8, 600) : undefined
    return {
      mode: 'code',
      label: (isEdit ? '正在修改 · ' : '正在编写 · ') + (targetPath || '文件草稿'),
      lang: targetPath.split('.').pop() || 'text',
      text: safeText,
      ...(safeBefore ? { beforePreview: safeBefore } : {}),
      chars: body.length,
      lines: countLines(body),
    }
  }
  if (isEdit && beforeBody && beforeBody.length > 8) {
    return {
      mode: 'action',
      label: `定位待改片段 · ${targetPath || '文件'}（${countLines(beforeBody)} 行）`,
      lang: 'text',
      text: '',
      chars: beforeBody.length,
      lines: countLines(beforeBody),
    }
  }
  if (targetPath) {
    return {
      mode: 'action',
      label: `${isEdit ? '准备修改' : '准备写入'} ${targetPath}`,
      lang: 'text',
      text: '',
      chars: 0,
      lines: 0,
    }
  }
  return undefined
}

const simpleLiveTargets: Record<string, (peekClean: (f: string, max: number) => string) => LiveStream | undefined> = {
  terminal: (peek) => {
    const cmd = peek('command', 220)
    return cmd ? { mode: 'cmd', label: '准备执行终端', lang: 'sh', text: cmd, chars: cmd.length, lines: countLines(cmd) } : undefined
  },
  check: (peek) => {
    const cmd = peek('command', 220)
    return cmd ? { mode: 'cmd', label: '准备验证', lang: 'sh', text: cmd, chars: cmd.length, lines: 1 } : undefined
  },
  look: (peek) => {
    const t = peek('path', 90) || peek('query', 90)
    return { mode: 'action', label: t ? `准备查看 ${t}` : '准备读取项目资料', lang: 'text', text: '', chars: 0, lines: 0 }
  },
  read: (peek) => {
    const t = peek('path', 90)
    return { mode: 'action', label: t ? `准备查看 ${t}` : '准备读取项目资料', lang: 'text', text: '', chars: 0, lines: 0 }
  },
  list: (peek) => {
    const t = peek('path', 90)
    return { mode: 'action', label: t ? `准备查看 ${t}` : '准备读取项目资料', lang: 'text', text: '', chars: 0, lines: 0 }
  },
  find: (peek) => {
    const t = peek('query', 90) || peek('path', 90)
    return { mode: 'action', label: t ? `准备检索代码 ${t}` : '准备读取项目资料', lang: 'text', text: '', chars: 0, lines: 0 }
  },
  search: (peek) => {
    const t = peek('query', 90)
    return t ? { mode: 'action', label: `准备检索 ${t}`, lang: 'text', text: '', chars: 0, lines: 0 } : undefined
  },
  web_search: (peek) => {
    const t = peek('query', 90)
    return t ? { mode: 'action', label: `准备检索 ${t}`, lang: 'text', text: '', chars: 0, lines: 0 } : undefined
  },
  read_url: (peek) => {
    const t = peek('url', 90)
    return t ? { mode: 'action', label: `准备读取网页 ${t}`, lang: 'text', text: '', chars: 0, lines: 0 } : undefined
  },
  read_tab: () => ({ mode: 'action', label: '准备读取当前标签页', lang: 'text', text: '', chars: 0, lines: 0 }),
  preview: (peek) => {
    const t = peek('path', 90)
    return t ? { mode: 'action', label: `准备离线预览 ${t}`, lang: 'text', text: '', chars: 0, lines: 0 } : undefined
  },
  delegate: (peek) => {
    const role = peek('role', 48)
    return { mode: 'action', label: role ? `准备委派子代理 · ${role}` : '准备并行委派子代理', lang: 'text', text: '', chars: 0, lines: 0 }
  },
}

export function buildLiveStream(raw: string): LiveStream | undefined {
  const act = peekJsonString(raw, 'action')
  if (!act || act === 'finish' || act === 'blocked' || act === 'handoff') return undefined
  const peekClean = (field: string, max: number) => cleanText(peekJsonString(raw, field), max)
  if (act === 'write' || act === 'edit' || act === 'change') {
    return buildCodeLiveStream(act, raw, peekClean)
  }
  return simpleLiveTargets[act]?.(peekClean)
}

export function tailPreview(raw: string, maxLines = 24, maxChars = 2400) {
  const sliced = raw.length > maxChars ? raw.slice(-maxChars) : raw
  const parts = sliced.split(/\r?\n/)
  return parts.length > maxLines ? parts.slice(-maxLines).join('\n') : sliced
}

export function countLines(raw: string) {
  if (!raw) return 0
  let count = 1
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) === 10) count++
  return count
}

export function formatMs(ms?: number) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

export function cacheSummary(rounds?: RoundStat[]) {
  if (!rounds?.length) return undefined
  let input = 0
  let output = 0
  let cached = 0
  let cachedInput = 0
  for (const r of rounds) {
    input += r.input
    output += r.output
    if (typeof r.cached === 'number' && r.cached >= 0 && r.input > 0) {
      cached += Math.min(r.cached, r.input)
      cachedInput += r.input
    }
  }
  const hit = cachedInput > 0 ? Math.round((100 * cached) / cachedInput) : undefined
  return { count: rounds.length, input, output, cached, hit }
}

export function formatTokenCount(tokens?: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(1)}M`
  if (tokens >= 100000) return `${Math.round(tokens / 1000)}K`
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`
  return String(Math.round(tokens))
}

export function contextSummary(rounds?: RoundStat[]): number | undefined {
  if (!rounds?.length) return undefined
  for (let i = rounds.length - 1; i >= 0; i--) {
    const r = rounds[i]
    const total = r.input + r.output
    if (total > 0) return total
  }
  return undefined
}

function roundGenerationMs(r: RoundStat): number {
  const sane = (ms: number) => ms >= 150 && (r.output * 1000) / ms <= 600
  if (typeof r.genMs === 'number' && Number.isFinite(r.genMs) && sane(r.genMs)) return r.genMs
  if (typeof r.ttfbMs === 'number' && Number.isFinite(r.ttfbMs) && r.ttfbMs > 0) {
    const delta = r.ms - r.ttfbMs
    if (sane(delta)) return delta
  }
  return r.ms
}

export function speedSummary(rounds?: RoundStat[]): number | undefined {
  if (!rounds?.length) return undefined
  let output = 0
  let totalMs = 0
  for (const r of rounds) {
    if (r.output > 0 && r.ms > 0) {
      output += r.output
      totalMs += roundGenerationMs(r)
    }
  }
  if (output <= 0 || totalMs < 250) return undefined
  return Math.max(1, Math.round((output * 1000) / totalMs))
}

export function splitEventName(name: string): { verb: string; target: string } {
  const trimmed = name.trim()
  const idx = trimmed.indexOf(' ')
  if (idx <= 0) return { verb: trimmed, target: '' }
  return { verb: trimmed.slice(0, idx), target: trimmed.slice(idx + 1).trim() }
}

export function hasStepDetails(event: Event) {
  return Boolean(event.diff || event.output || event.error || event.command || event.sources?.length)
}

export const hiddenMetaKinds = new Set(['handoff', 'apply', 'inspect', 'plan', 'memory', 'compact'])

export type TimelineEntry =
  | { type: 'single'; event: Event; key: string }
  | { type: 'batch'; events: Event[]; key: string; ms: number; failed: boolean }

export function groupTimeline(events: Event[]): TimelineEntry[] {
  const visible = events.filter((e) => !hiddenMetaKinds.has(e.kind) || e.ok === false)
  const out: TimelineEntry[] = []
  let i = 0
  while (i < visible.length) {
    const current = visible[i]
    if (current.batchId && current.kind === 'read') {
      const group = [current]
      let j = i + 1
      while (j < visible.length && visible[j].batchId === current.batchId && visible[j].kind === 'read') {
        group.push(visible[j])
        j++
      }
      if (group.length >= 2) {
        const ms = group.reduce((max, item) => Math.max(max, item.ms || 0), 0)
        out.push({
          type: 'batch',
          events: group,
          key: current.batchId,
          ms,
          failed: group.some((item) => item.ok === false),
        })
        i = j
        continue
      }
    }
    out.push({ type: 'single', event: current, key: current.id || `step-${i}` })
    i++
  }
  return out
}

export function aggregateDiff(events: Event[]) {
  let added = 0
  let removed = 0
  for (const e of events) {
    if (e.ok && e.diff) {
      added += e.diff.added
      removed += e.diff.removed
    }
  }
  return { added, removed }
}

export function record(turn: Turn): Log | undefined {
  const data = turn.extension as Log | undefined
  return data?.schema === 'eyra/1' && Array.isArray(data.events) ? data : undefined
}

function safeDiff(raw: unknown): ToolDiff | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const item = raw as Record<string, unknown>
  if (typeof item.before !== 'string' || typeof item.after !== 'string') return undefined
  if (containsCredential(item.before) || containsCredential(item.after)) return undefined
  const added = Number.isFinite(Number(item.added)) ? Math.max(0, Math.trunc(Number(item.added))) : 0
  const removed = Number.isFinite(Number(item.removed)) ? Math.max(0, Math.trunc(Number(item.removed))) : 0
  return {
    before: item.before.slice(0, 420),
    after: item.after.slice(0, 420),
    added,
    removed,
  }
}

function safeOutput(raw: unknown, max = 1600): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (containsCredential(trimmed)) return '（输出含疑似凭据，已隐藏）'
  return tailPreview(trimmed, 28, max)
}

function safeSources(result: Reply): string[] | undefined {
  const list: string[] = []
  if (Array.isArray(result.citations)) {
    for (const item of result.citations) {
      if (typeof item === 'string' && /^https?:\/\//i.test(item)) list.push(item)
    }
  }
  if (Array.isArray(result.data)) {
    for (const item of result.data) {
      const url = item && typeof item === 'object' ? (item as { url?: unknown }).url : undefined
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) list.push(url)
    }
  }
  if (typeof result.url === 'string' && /^https?:\/\//i.test(result.url)) {
    list.push(result.url)
  }
  const unique = [...new Set(list)].slice(0, 6)
  return unique.length ? unique : undefined
}

function formatBytes(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`
}

function formatPreviewDetail(result: Reply): string {
  const base = `${String(result.width)} × ${String(result.height)} · ${String(result.errors)} 个错误 · 溢出 ${String(result.overflow)} px`
  const imgs = result.images as { total?: number; loaded?: number; broken?: number } | undefined
  if (!imgs || typeof imgs.total !== 'number' || imgs.total <= 0) return base
  const imgTag = (imgs.broken ?? 0) > 0 ? `${imgs.broken}/${imgs.total} 图未加载` : `${imgs.loaded ?? imgs.total}/${imgs.total} 图就绪`
  return `${base} · ${imgTag}`
}

function formatOkDetail(
  action: string,
  result: Reply,
  diff: ToolDiff | undefined,
  sources: string[] | undefined
) {
  if (result.rendered === true) return formatPreviewDetail(result)
  if (diff && (diff.added || diff.removed)) {
    return `+${diff.added} -${diff.removed}${result.readBack ? ' · 已回读' : ''}`
  }
  if (typeof result.bytes === 'number' && action !== 'read') {
    const lines = typeof result.lines === 'number' && result.lines > 0 ? `${result.lines} 行 · ` : ''
    return lines + formatBytes(result.bytes) + (result.readBack ? ' · 已回读' : '')
  }
  if (action === 'read') {
    const lines = typeof result.lines === 'number' && result.lines > 0 ? `${result.lines} 行` : ''
    const length = typeof result.text === 'string' ? result.text.length : undefined
    const bytes = typeof result.bytes === 'number' ? result.bytes : length
    const size = bytes === undefined ? '' : formatBytes(bytes)
    return [lines, size, result.next ? '分段' : ''].filter(Boolean).join(' · ') || undefined
  }
  if (action === 'read_tab' && typeof result.title === 'string' && result.title) {
    return result.title.slice(0, 36)
  }
  if (action === 'delegate' && Array.isArray(result.reports)) {
    return `${result.reports.length} 名子代理已完成`
  }
  if (Array.isArray(result.items)) return `${result.items.length} 项`
  if (sources?.length) return `${sources.length} 条来源`
  if (action === 'view_image') {
    if (result.ocr) return 'OCR 文字'
    if (result.stitched === true && typeof result.count === 'number') return `拼接 ${result.count} 张图`
    if (typeof result.count === 'number' && result.count > 1) return `载入 ${result.count} 张图`
    return '已载入画面'
  }
  return undefined
}

export function summarizeOutcome(action: string, result: Reply) {
  const ok = !result.error && !result.cancelled && !result.stopped && (result.code === undefined || result.code === 0)
  const diff = safeDiff(result.diff)
  const exitCode = typeof result.code === 'number' ? result.code : undefined
  const sources = safeSources(result)
  const output = safeOutput(
    result.output ?? (action === 'preview' ? result.diagnostic ?? (!ok ? result.detail : undefined) : undefined)
  )
  const error = ok ? undefined : cleanText(result.error, 180) || (result.stopped ? '执行超时' : '未通过')
  const detail = ok ? formatOkDetail(action, result, diff, sources) : undefined
  return { ok, detail, diff, exitCode, output, sources, error }
}

export function formatExecutionLogText(log: Log, title?: string): string {
  const lines: string[] = []
  const stats = cacheSummary(log.rounds)
  const speed = speedSummary(log.rounds)
  lines.push(`# Eyra Agent 执行日志${title ? ` · ${title}` : ''}`)
  lines.push(
    [
      log.runId ? `批次: ${log.runId}` : '',
      log.modelName ? `模型: ${log.modelGroup ? `${log.modelGroup} / ` : ''}${log.modelName}` : '',
      log.protocol ? `协议: ${log.protocol}` : '',
      log.folder ? `目录: ${log.folder}` : '',
      `状态: ${log.state}`,
      log.elapsed !== undefined ? `总耗时: ${formatMs(log.elapsed)}` : '',
    ]
      .filter(Boolean)
      .join('  |  ')
  )
  if (stats) {
    lines.push(
      `模型统计: ${stats.count} 轮  |  输入 ${stats.input.toLocaleString()}  |  输出 ${stats.output.toLocaleString()}${
        stats.hit !== undefined ? `  |  缓存命中 ${stats.cached.toLocaleString()} (${stats.hit}%)` : ''
      }${speed !== undefined ? `  |  吞吐 ${speed} tok/s` : ''}`
    )
  }
  if (log.plan.length) {
    lines.push(`\n## 计划进度 (${log.done}/${log.plan.length})`)
    log.plan.forEach((step, idx) => {
      let fallbackSt = 'pending'
      if (idx < log.done) fallbackSt = 'completed'
      else if (idx === log.done) fallbackSt = 'in_progress'
      const st = log.planStatuses?.[idx] ?? fallbackSt
      const markMap: Record<string, string> = { completed: '[x]', in_progress: '[>]', blocked: '[!]' }
      const mark = markMap[st] ?? '[ ]'
      lines.push(`  ${mark} ${step}`)
    })
  }
  if (log.rounds?.length) {
    lines.push('\n## 模型调用轮次')
    log.rounds.forEach((r, idx) => {
      const hitPct = typeof r.cached === 'number' && r.input > 0 ? ` (${Math.round((100 * r.cached) / r.input)}%)` : ''
      const parts = [
        `R${r.round ?? idx + 1}`,
        r.at !== undefined ? `@${clock(r.at)}` : '',
        r.protocol || log.protocol || '',
        `耗时 ${formatMs(r.ms)}`,
        r.ttfbMs !== undefined ? `首包 ${formatMs(r.ttfbMs)}` : '',
        `in=${r.input} out=${r.output}${typeof r.cached === 'number' ? ` cached=${r.cached}${hitPct}` : ''}`,
        r.retries ? `重试=${r.retries}` : '',
        r.tools?.length ? `tools=[${r.tools.join(',')}]` : '',
        r.requestId ? `req=${r.requestId}` : '',
      ].filter(Boolean)
      lines.push(`  - ${parts.join(' · ')}`)
    })
  }
  if (log.crew?.length) {
    lines.push('\n## 子代理协作')
    for (const c of log.crew) {
      lines.push(`  - [${c.name}] ${c.state} · ${c.steps} 步${c.ms ? ` · ${formatMs(c.ms)}` : ''}${c.report ? `\n    ${c.report.replaceAll('\n', '\n    ')}` : ''}`)
    }
  }
  if (log.events.length) {
    lines.push('\n## 工具与事件时间线')
    for (const ev of log.events) {
      const stamp = ev.at !== undefined ? `[${clock(ev.at)}] ` : ''
      let status = 'RUNNING'
      if (ev.ok === true) status = 'OK'
      else if (ev.ok === false) status = 'FAIL'
      const meta = [ev.detail, ev.ms !== undefined ? formatMs(ev.ms) : '', ev.error ? `ERR: ${ev.error}` : '']
        .filter(Boolean)
        .join(' · ')
      lines.push(`  ${stamp}${status}  ${ev.name}${meta ? `  (${meta})` : ''}`)
      if (ev.command) lines.push(`      $ ${ev.command}`)
      if (ev.output) {
        const preview = tailPreview(ev.output, 10, 800)
        lines.push(`      ${preview.replaceAll('\n', '\n      ')}`)
      }
    }
  }
  return lines.join('\n')
}

export function buildSanitizedRunSummary(log: Log, elapsedMs: number): Record<string, unknown> {
  const stats = cacheSummary(log.rounds)
  const diff = aggregateDiff(log.events)
  return {
    runId: log.runId,
    protocol: log.protocol,
    modelName: log.modelName,
    modelGroup: log.modelGroup,
    folder: log.folder,
    state: log.state,
    elapsed: elapsedMs,
    rounds: log.rounds?.slice(-48) ?? [],
    stats,
    diff,
    plan: log.plan,
    done: log.done,
    crewCount: log.crew?.length ?? 0,
    events: log.events.slice(-64).map((e) => ({
      id: e.id,
      at: e.at,
      round: e.round,
      kind: e.kind,
      name: e.name,
      ok: e.ok,
      ms: e.ms,
      detail: e.detail,
      exitCode: e.exitCode,
      error: e.error,
      output: e.output ? e.output.slice(-600) : undefined,
    })),
  }
}

export class RunLedger {
  readonly log: Log
  readonly started = Date.now()
  readonly sources = new Set<string>()
  private readonly usage = { input: 0, output: 0, cached: 0 }
  private verified = false
  private hasUsage = false
  private completeUsage = true
  private knownCache = true
  private cacheRounds = 0
  private lastTitle: string
  private pendingNote = ''
  private seq = 0
  private runningEvent?: Event
  private onPersistRun?: (log: Log, elapsed: number) => void
  private persistedRun = false

  constructor(
    private readonly task: Progress,
    private readonly onChange: (data: unknown, title?: string) => void,
    private readonly onUpdate: (value: string) => void,
    init: {
      runId?: string
      protocol?: 'responses' | 'chat-tools' | 'chat-json'
      modelName?: string
      modelGroup?: string
      dual: boolean
      artifact: boolean
      folder?: string
      goal?: string
      pending: boolean
      title: string
      onPersistRun?: (log: Log, elapsed: number) => void
    }
  ) {
    this.lastTitle = init.title
    this.onPersistRun = init.onPersistRun
    this.log = {
      runId: init.runId || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `run-${Date.now()}`),
      protocol: init.protocol,
      modelName: init.modelName,
      modelGroup: init.modelGroup,
      schema: 'eyra/1',
      dual: init.dual,
      artifact: init.artifact || undefined,
      folder: init.folder,
      goal: init.goal,
      pending: init.pending,
      plan: [],
      done: 0,
      events: [],
      notes: [],
      checkpoints: [],
      rounds: [],
      state: 'running',
    }
    live.set(task, this.log)
  }

  private persisted(): Log {
    const { liveStream: _drop, liveNote: _dropNote, liveThinking: _dropThinking, ...stored } = this.log
    return stored
  }

  private hasActivity() {
    return (
      this.log.events.length > 0 ||
      this.log.plan.length > 0 ||
      !!this.log.crew?.length ||
      !!this.log.handoff ||
      !!this.log.checks?.length
    )
  }

  save(title?: string) {
    if (title) this.lastTitle = title
    const snapshot = this.persisted()
    this.onChange(snapshot, this.lastTitle || undefined)
    if (this.onPersistRun && (this.hasActivity() || this.persistedRun)) {
      this.persistedRun = true
      this.onPersistRun(snapshot, Date.now() - this.started)
    }
    pulseLive()
  }

  report(phase: string) {
    this.save()
    this.task.note(phase)
  }

  narrate(text: string, streaming = false) {
    const line = cleanText(text, 240)
    if (!line) return
    if (streaming) {
      if (this.log.liveNote === line) return
      this.log.liveNote = line
      pulseLive(true)
      return
    }
    this.log.liveNote = undefined
    if (this.log.say === line) return
    this.log.say = line
    this.pendingNote = line
    const list = (this.log.commentary ??= [])
    const prev = list.at(-1)
    if (prev === line) {
      pulseLive()
      return
    }
    if (prev && line.startsWith(prev)) {
      list[list.length - 1] = line
    } else if (!prev || !prev.startsWith(line)) {
      list.push(line)
      if (list.length > 12) list.shift()
    }
    pulseLive()
  }

  markVerified() {
    this.verified = true
  }

  addSources(urls?: string[], collector?: string[]) {
    if (!urls?.length) return
    for (const url of urls) {
      this.sources.add(url)
      collector?.push(url)
    }
  }

  recordUsage(
    round: { input: number; output: number; cached?: number } | undefined,
    ms: number,
    meta?: {
      protocol?: 'responses' | 'chat-tools' | 'chat-json'
      requestId?: string
      ttfbMs?: number
      genMs?: number
      tools?: string[]
      retries?: number
      startedAt?: number
    }
  ) {
    const rounds = (this.log.rounds ??= [])
    const roundNo = rounds.length + 1
    const at = Math.max(0, (meta?.startedAt ?? Date.now() - ms) - this.started)
    if (!round) {
      this.completeUsage = false
      this.knownCache = false
      if (meta && (meta.requestId || meta.tools?.length || meta.retries)) {
        rounds.push({
          round: roundNo,
          at,
          protocol: meta.protocol ?? this.log.protocol,
          requestId: meta.requestId,
          ttfbMs: meta.ttfbMs,
          genMs: meta.genMs,
          input: 0,
          output: 0,
          ms,
          tools: meta.tools,
          retries: meta.retries,
        })
        pulseLive()
      }
      return
    }
    this.hasUsage = true
    this.usage.input += round.input
    this.usage.output += round.output
    if (typeof round.cached === 'number') {
      this.usage.cached += round.cached
      this.cacheRounds++
    } else {
      this.knownCache = false
    }
    rounds.push({
      round: roundNo,
      at,
      ...(meta?.protocol || this.log.protocol ? { protocol: meta?.protocol ?? this.log.protocol } : {}),
      ...(meta?.requestId ? { requestId: meta.requestId } : {}),
      ...(meta?.ttfbMs !== undefined ? { ttfbMs: meta.ttfbMs } : {}),
      ...(meta?.genMs !== undefined ? { genMs: meta.genMs } : {}),
      input: round.input,
      output: round.output,
      cached: round.cached,
      ms,
      ...(meta?.tools?.length ? { tools: meta.tools } : {}),
      ...(meta?.retries ? { retries: meta.retries } : {}),
    })
    const stats = cacheSummary(rounds)
    const context = contextSummary(rounds)
    const tokPerSec = speedSummary(rounds)
    if (context || stats?.hit !== undefined || tokPerSec) {
      this.task.setMetrics({ context, cacheHit: stats?.hit, tokPerSec })
    }
    pulseLive()
  }

  updateLiveDraft(raw: string) {
    const next = buildLiveStream(raw)
    if (!next) return
    this.log.liveStream = next
    this.log.liveThinking = undefined
    pulseLive(true)
  }

  updateLiveThinking(raw: string) {
    const trimmed = raw.trim()
    if (!trimmed || containsCredential(trimmed)) return
    const preview = tailPreview(trimmed, 12, 900)
    if (!preview || this.log.liveThinking === preview) return
    this.log.liveThinking = preview
    pulseLive(true)
  }

  clearLiveThinking() {
    if (!this.log.liveThinking) return
    this.log.liveThinking = undefined
    pulseLive(true)
  }

  updateRunningOutput(raw: string) {
    if (!this.runningEvent || this.runningEvent.ok !== undefined) return
    const cleaned = safeOutput(raw, 1600)
    if (!cleaned || this.runningEvent.output === cleaned) return
    this.runningEvent.output = cleaned
    pulseLive(true)
  }

  clearLiveDraft() {
    if (this.log.liveStream || this.log.liveNote || this.log.liveThinking) {
      this.log.liveStream = undefined
      this.log.liveNote = undefined
      this.log.liveThinking = undefined
      pulseLive()
    }
  }

  startEvent(action: string, call: Call, guide: boolean, parallel = 0) {
    this.log.liveNote = undefined
    this.log.liveThinking = undefined
    const batchImgDetail =
      action === 'view_image' && Array.isArray(call.paths) && call.paths.length > 1
        ? `${cleanText(call.paths[0], 45)} 等 ${call.paths.length} 张`
        : ''
    const detail = batchImgDetail || cleanText(call.path || call.command || call.query || call.url || call.tool, 75)
    const label = parallel
      ? `并行读取 ${parallel} 个文件`
      : (actionLabels[action] || action) + (detail ? ' ' + detail : '')
    const id = `ev-${++this.seq}`
    const now = Date.now()
    const event: Event = {
      id,
      at: Math.max(0, now - this.started),
      round: (this.log.rounds?.length ?? 0) || undefined,
      name: label,
      kind: action,
      guide,
      path: cleanText(call.path, 420) || undefined,
      command: action === 'terminal' || action === 'check' ? cleanText(call.command, 260) || undefined : undefined,
      query: action === 'find' || action === 'search' ? cleanText(call.query, 160) || undefined : undefined,
      url: action === 'read_url' ? cleanText(call.url, 260) || undefined : undefined,
      note: this.pendingNote || undefined,
      batchId: parallel ? id : undefined,
    }
    this.pendingNote = ''
    if (action === 'terminal' || action === 'check') this.runningEvent = event
    this.log.events.push(event)
    this.report(label)
    return { event, startedAt: now }
  }

  finishEvent(event: Event, startedAt: number, action: string, result: Reply) {
    if (this.runningEvent === event) this.runningEvent = undefined
    if ((action === 'write' || action === 'edit') && result.saved) {
      event.path = cleanText(result.path || result.saved, 420) || event.path
    }
    const summary = summarizeOutcome(action, result)
    event.ms = Math.max(0, Date.now() - startedAt)
    event.ok = summary.ok
    event.detail = summary.detail
    event.diff = summary.diff
    event.exitCode = summary.exitCode
    event.output = summary.output ?? event.output
    event.sources = summary.sources
    event.error = summary.error
    this.report(event.ok ? event.name : `${event.name}  ${cleanText(summary.error, 70)}`)
  }

  recordBatchSubEvent(batchId: string | undefined, call: Call, result: Reply, guide: boolean, ms: number) {
    const pathText = cleanText(call.path, 420)
    const summary = summarizeOutcome(call.action, result)
    const label = `${actionLabels[call.action] || call.action} ${cleanText(call.path, 100)}`.trim()
    this.log.events.push({
      id: `ev-${++this.seq}`,
      at: Math.max(0, Date.now() - this.started),
      round: (this.log.rounds?.length ?? 0) || undefined,
      kind: call.action,
      path: pathText || undefined,
      name: label,
      guide,
      ok: summary.ok,
      ms: Math.max(0, ms),
      detail: summary.detail,
      diff: summary.diff,
      error: summary.error,
      batchId,
    })
  }

  settle(
    model: Model,
    content: string,
    done: boolean,
    introduced: boolean,
    localNotice?: string
  ): JobResult & { localNotice?: string } {
    this.runningEvent = undefined
    this.log.state = done ? 'done' : 'paused'
    this.log.elapsed = Date.now() - this.started
    this.log.liveStream = undefined
    this.log.liveNote = undefined
    this.log.liveThinking = undefined
    if (!introduced && this.task.lead) this.task.setLead('')
    const plainChat = done && !localNotice && !this.hasActivity()
    if (plainChat) {
      this.onChange(undefined, this.lastTitle || undefined)
      if (this.persistedRun) this.onPersistRun?.(this.persisted(), this.log.elapsed)
      pulseLive()
    } else {
      this.save()
    }
    if (content) this.onUpdate(content)
    const cachedOut = this.knownCache || this.cacheRounds > 0 ? this.usage.cached : undefined
    return {
      model,
      content,
      localNotice,
      usage: this.hasUsage && this.completeUsage ? { ...this.usage, cached: cachedOut } : undefined,
      sources: this.sources.size ? [...this.sources] : undefined,
      verifiedSearch: this.verified || undefined,
    }
  }

  finalize() {
    this.runningEvent = undefined
    this.log.liveStream = undefined
    this.log.liveNote = undefined
    this.log.liveThinking = undefined
    if (this.log.state === 'running') {
      this.log.state = 'paused'
      this.log.elapsed = Date.now() - this.started
      const empty =
        this.log.events.length === 0 &&
        this.log.plan.length === 0 &&
        !this.log.crew?.length &&
        !this.log.handoff &&
        !this.log.checks?.length
      if (empty) this.onChange(undefined, this.lastTitle || undefined)
      else this.save()
    }
    live.delete(this.task)
  }
}
