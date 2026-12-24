import { containsCredential } from '@/features/workbench/intents'
import { isDesktopBudget } from '@/features/workbench/session'
import type {
  Image26Background,
  Image26Complexity,
  Image26Format,
  Image26InputFidelity,
  Image26Operation,
  Image26Quality,
} from './image-gen-26'

export const labels = {
  document: '文档',
  image: '图片',
  slides: '演示文稿',
  table: '表格',
  chart: '图表',
  html: '网页',
} as const
export type Kind = keyof typeof labels

export type Chart = {
  kind: 'chart'
  mode: 'bar' | 'line'
  labels: string[]
  values: number[]
  unit: string
}

export type Page = { title: string; body: string; chart?: Chart }

export type ImageMeta = {
  model?: string
  group?: string
  size?: string
  quality?: Image26Quality
  complexity?: Image26Complexity
  format?: Image26Format
  background?: Image26Background
  inputFidelity?: Image26InputFidelity
}

export const IMAGE_GRADES = ['C', 'B', 'A', 'S', 'SR', 'SSR'] as const
export type ImageGrade = (typeof IMAGE_GRADES)[number]

export type ImageFeedback = {
  grade?: ImageGrade
  score?: number
  comment?: string
  updatedAt?: number
}

export type ImageSlot = {
  id: string
  src: string
  prompt: string
  label?: string
  revisedPrompt?: string
  width?: number
  height?: number
  status?: 'ready' | 'generating' | 'error'
  error?: string
  meta?: ImageMeta
  feedback?: ImageFeedback
}

export type ImageContainer = {
  id: string
  code: string
  title: string
  x: number
  y: number
  width?: number
  collapsed?: boolean
  updatedAt?: number
}

export type ArchiveCategory = 'character' | 'scene' | 'template'

export type ArchiveSample = {
  id: string
  src: string
  title?: string
  prompt: string
  width?: number
  height?: number
}

export type PromptTemplate = {
  id: string
  code: string
  name: string
  prompt: string
  category?: ArchiveCategory
  folder?: string
  samples?: ArchiveSample[]
  rules?: string
  refWorkIds: string[]
  notes?: string
  version: number
  x?: number
  y?: number
  updatedAt: number
}

export type TrashItem = {
  work: Work
  removedAt: number
  previousContainerId?: string
  group?: { batch: string; container: ImageContainer; order: string[] }
}

export type Content =
  | { kind: 'document'; subtype?: 'document' | 'novel'; pages: Page[]; revision: number }
  | { kind: 'image'; images: ImageSlot[]; operation?: Image26Operation | 'import' }
  | { kind: 'slides'; pages: Page[] }
  | { kind: 'table'; rows: string[][] }
  | Chart
  | { kind: 'html'; html: string }

export type Work = Content & {
  id: string
  code: string
  title: string
  x: number
  y: number
  containerId?: string
  sourceIds?: string[]
  updatedAt?: number
}

export type ToolTrace = {
  id: string
  name: string
  brief: string
  status: 'running' | 'done' | 'error' | 'stopped'
  summary?: string
  meta?: string
  workIds?: string[]
}

export type ChatRef = {
  code: string
  title: string
  kind: Kind
}

export type TurnMeta = {
  protocol?: 'responses' | 'chat-tools' | 'chat-json'
  rounds?: number
  elapsedMs?: number
  ttfbMs?: number
  context?: number
  cacheHit?: number
  tokPerSec?: number
  requestId?: string
}

export type ChatEntry = {
  id: string
  role: 'user' | 'assistant'
  content: string
  at?: number
  refs?: ChatRef[]
  tools?: ToolTrace[]
  meta?: TurnMeta
  systemCallback?: boolean
}

export type Board = {
  version: 4
  works: Work[]
  containers?: ImageContainer[]
  templates?: PromptTemplate[]
  archiveFolders?: string[]
  trash?: TrashItem[]
  dialogue: ChatEntry[]
  draft: string
  refs: string[]
  workflowMode?: boolean
  budget?: number
  parameters?: Record<string, string>
  favorites?: string[]
  chatModelKey?: string
  imageModelKey?: string
}

export const cardW = 340
export const cardH = 304

export const emptyBoard = (): Board => ({
  version: 4,
  works: [],
  dialogue: [],
  draft: '',
  refs: [],
})

const codePrefixes: Record<Kind, string> = {
  image: 'IMG',
  document: 'DOC',
  slides: 'SLD',
  table: 'TBL',
  chart: 'CHT',
  html: 'WEB',
}

export function nextWorkCode(works: Work[], kind: Kind): string {
  const prefix = codePrefixes[kind]
  const used = new Set(works.map((w) => w.code))
  for (let n = 1; n <= 999; n++) {
    const candidate = `${prefix}-${String(n).padStart(2, '0')}`
    if (!used.has(candidate)) return candidate
  }
  return `${prefix}-${Date.now().toString(36).slice(-4).toUpperCase()}`
}

export function grid(works: Work[]): Work[] {
  const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(works.length))))
  return works.map((w, i) => ({
    ...w,
    x: (i % cols) * (cardW + 44),
    y: Math.floor(i / cols) * (cardH + 48),
  }))
}

export function sanitizeText(value: unknown, limit = 12000): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  return raw
    .slice(0, limit)
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g, '[已脱敏]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[已脱敏]')
    .slice(0, limit)
}

export function say(
  board: Board,
  role: ChatEntry['role'],
  content: string,
  extra?: Partial<Omit<ChatEntry, 'id' | 'role' | 'content'>>
): Board {
  const safeContent = sanitizeText(content, 12000)
  const entry: ChatEntry = {
    id: crypto.randomUUID(),
    role,
    content: containsCredential(safeContent) ? '（包含疑似敏感凭据的内容已脱敏）' : safeContent,
    at: Date.now(),
    ...extra,
  }
  return {
    ...board,
    dialogue: [...board.dialogue, entry].slice(-60),
  }
}

export function addWork(
  list: Work[],
  title: string,
  content: Content,
  opts?: { sourceIds?: string[]; anchor?: { x: number; y: number } }
): Work {
  if (list.length >= 64) {
    throw Error('这张画布最多放 64 件作品，请先导出并整理。')
  }
  const code = nextWorkCode(list, content.kind)
  const fresh: Work = {
    ...content,
    id: crypto.randomUUID(),
    code,
    title,
    x: opts?.anchor ? opts.anchor.x + cardW + 52 : 0,
    y: opts?.anchor ? opts.anchor.y : 0,
    ...(opts?.sourceIds?.length ? { sourceIds: [...new Set(opts.sourceIds)] } : {}),
    updatedAt: Date.now(),
  }
  if (opts?.anchor) {
    while (
      list.some(
        (w) => Math.abs(w.x - fresh.x) < cardW + 18 && Math.abs(w.y - fresh.y) < cardH + 18
      )
    ) {
      fresh.y += cardH + 40
    }
    list.push(fresh)
    return fresh
  }
  const previous = grid(list)
  const hasManual = list.some((w, i) => w.x !== previous[i].x || w.y !== previous[i].y)
  const placed = grid([...list, fresh])
  const next = placed[placed.length - 1]
  if (!hasManual) {
    list.splice(0, list.length, ...placed)
  } else {
    while (
      list.some(
        (w) => Math.abs(w.x - next.x) < cardW + 18 && Math.abs(w.y - next.y) < cardH + 18
      )
    ) {
      next.x += cardW + 44
    }
    list.push(next)
  }
  return next
}

function uniqueNamedWork(works: Work[], lower: string): Work | undefined {
  const matches = works.filter((w) => w.title.toLowerCase() === lower)
  return matches.length === 1 ? matches[0] : undefined
}

export function findWorkByRef(works: Work[], key: string): Work | undefined {
  const cleanKey = key.trim().replace(/^@/, '')
  if (!cleanKey) return undefined
  const lower = cleanKey.toLowerCase()
  return (
    works.find((w) => w.code.toLowerCase() === lower) ??
    works.find((w) => w.id === cleanKey) ??
    uniqueNamedWork(works, lower)
  )
}

export function documentWordCount(pages: Page[]): number {
  return pages.reduce((n, p) => n + p.body.length, 0)
}

export function documentToMarkdown(title: string, pages: Page[]): string {
  const parts = [`# ${title}`]
  for (const p of pages) {
    if (p.title) parts.push(`## ${p.title}`)
    parts.push(p.body)
  }
  return parts.filter(Boolean).join('\n\n')
}

export function markdownToPages(raw: string, docTitle?: string): Page[] {
  let source = raw.trim()
  if (!source) return [{ title: '', body: '' }]
  // Strip redundant leading H1 if it merely repeats the document title followed by subheadings
  if (docTitle) {
    const firstBreak = source.indexOf('\n')
    if (firstBreak > 0) {
      const firstLine = source.slice(0, firstBreak).trim()
      const rest = source.slice(firstBreak + 1).trim()
      if (
        rest &&
        /^#\s+/.test(firstLine) &&
        firstLine.replace(/^#\s+/, '').trim() === docTitle.trim() &&
        /^#{1,3}\s+/.test(rest)
      ) {
        source = rest
      }
    }
  }
  const pages: Page[] = []
  for (const chunk of source.split(/(?=^#{1,3}\s+|^第[一二三四五六七八九十百千万零〇两\d]+[章回卷](?:\s|$))/mu)) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    const lines = trimmed.split(/\r?\n/)
    const hasHeading =
      lines.length > 1 && /^(?:#{1,3}\s+|第[一二三四五六七八九十百千万零〇两\d]+[章卷回](?:\s|$))/.test(lines[0])
    const title = hasHeading ? clean(lines.shift()!.replace(/^#+\s*/, ''), 180) : ''
    const rest = lines.join('\n').trim() || title
    for (let i = 0; i < rest.length; i += 55000) {
      pages.push({
        title: i ? '' : title,
        body: clean(rest.slice(i, i + 55000), 60000, true),
      })
    }
  }
  return pages.length ? pages.slice(0, 200) : [{ title: '', body: clean(source, 60000, true) }]
}

export function clean(value: unknown, limit = 500, required = false): string {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    containsCredential(value) ||
    (required && !value.trim())
  ) {
    throw Error('作品文字为空、过长或含有敏感信息，请调整后再试。')
  }
  return value.trim()
}

function array(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > max) {
    throw Error('作品内容不完整或超出本次处理上限。')
  }
  return v
}

export function tableRows(source: unknown): string[][] {
  let cells = 0
  const rows = array(source, 5001).map((row) =>
    array(row, 80).map((v) => {
      if (++cells > 50000) throw Error('单表最多读取 5 万个单元格。')
      if (typeof v === 'number' || typeof v === 'boolean') return String(v)
      return clean(v ?? '', 4000)
    })
  )
  const width = Math.max(...rows.map((r) => r.length))
  return rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''))
}

export function numberValue(x: unknown): number {
  const n =
    typeof x === 'number'
      ? x
      : typeof x === 'string' && /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/.test(x.trim())
        ? Number(x.trim().replace(/[,%]/g, ''))
        : NaN
  if (!Number.isFinite(n) || Math.abs(n) > 1e15) {
    throw Error('图表需要可计算的数字列。')
  }
  return n
}

export function statistics(rows: string[][]) {
  const records = rows.slice(1)
  return rows[0].flatMap((key, col) => {
    const cells = records.map((r) => r[col]).filter(Boolean)
    if (!cells.length) return []
    const percent = cells[0].endsWith('%')
    if (cells.some((v) => v.endsWith('%') !== percent)) return []
    try {
      const vals = cells.map(numberValue)
      const sum = vals.reduce((a, b) => a + b, 0)
      return [
        {
          column: col + 1,
          name: key.slice(0, 60),
          count: cells.length,
          percent,
          min: Math.min(...vals),
          max: Math.max(...vals),
          sum: percent ? undefined : Number(sum.toPrecision(13)),
          average: Number((sum / vals.length).toPrecision(10)),
        },
      ]
    } catch {
      return []
    }
  })
}

export function workFeedback(w: Work, slotIndex = 0): ImageFeedback | undefined {
  if (w.kind !== 'image') return undefined
  const fb = w.images[slotIndex]?.feedback ?? w.images[0]?.feedback
  if (!fb) return undefined
  return fb.grade || fb.score !== undefined || fb.comment ? fb : undefined
}

export function canvasDirectory(
  works: Work[],
  refs: Work[],
  containers?: ImageContainer[]
) {
  const refIds = new Set(refs.map((r) => r.id))
  const byContainer = new Map((containers ?? []).map((c) => [c.id, c]))
  return works.slice(0, 64).map((w) => {
    const container = w.containerId ? byContainer.get(w.containerId) : undefined
    const base = {
      code: w.code,
      kind: w.kind,
      title: w.title,
      pos: { x: Math.round(container ? container.x : w.x), y: Math.round(container ? container.y : w.y) },
      updatedAt: w.updatedAt,
      referenced: refIds.has(w.id),
      ...(container ? { container: container.code, containerTitle: container.title } : {}),
      ...(w.sourceIds?.length
        ? {
            sources: w.sourceIds
              .map((id) => works.find((x) => x.id === id)?.code)
              .filter(Boolean),
          }
        : {}),
    }
    if (w.kind === 'image') {
      const ready = w.images.filter((s) => s.src).length
      const first = w.images[0]
      const fb = workFeedback(w)
      return {
        ...base,
        imageCount: w.images.length,
        readyCount: ready,
        ...(first?.meta?.size ? { size: first.meta.size } : {}),
        ...(first?.meta?.model ? { model: first.meta.model } : {}),
        ...(first?.prompt ? { promptPreview: first.prompt.slice(0, 140) } : {}),
        ...(fb ? { feedback: fb } : {}),
      }
    }
    if (w.kind === 'document') {
      return {
        ...base,
        subtype: w.subtype ?? 'document',
        revision: w.revision,
        sections: w.pages.length,
        chars: documentWordCount(w.pages),
        headings: w.pages.map((p) => p.title).filter(Boolean).slice(0, 8),
      }
    }
    if (w.kind === 'table') {
      return { ...base, rows: Math.max(0, w.rows.length - 1), columns: w.rows[0]?.slice(0, 12) }
    }
    if (w.kind === 'slides') return { ...base, pages: w.pages.length }
    if (w.kind === 'chart') return { ...base, mode: w.mode, points: w.labels.length }
    return base
  })
}

function isSafeDataImage(src: unknown): src is string {
  return (
    typeof src === 'string' &&
    src.length <= 28_000_000 &&
    (src === '' || /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(src))
  )
}

const VALID_QUALITIES = new Set(['auto', 'low', 'medium', 'high'])
const VALID_COMPLEXITIES = new Set(['low', 'medium', 'high'])
const VALID_FORMATS = new Set(['png', 'webp', 'jpeg'])
const VALID_BACKGROUNDS = new Set(['auto', 'transparent', 'opaque'])
const VALID_FIDELITIES = new Set(['low', 'high'])
const VALID_PROTOCOLS = new Set<NonNullable<TurnMeta['protocol']>>(['responses', 'chat-tools', 'chat-json'])
const VALID_GRADES = new Set<string>(IMAGE_GRADES)
const VALID_KINDS = new Set<Work['kind']>(['document', 'image', 'slides', 'table', 'chart', 'html'])
const VALID_TRACE_STATUS = new Set<ToolTrace['status']>(['running', 'done', 'error', 'stopped'])

function parseFeedback(raw: unknown): ImageFeedback | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const grade = typeof obj.grade === 'string' && VALID_GRADES.has(obj.grade) ? (obj.grade as ImageGrade) : undefined
  const rawScore = typeof obj.score === 'number' && Number.isFinite(obj.score) ? Math.round(obj.score) : undefined
  const score = rawScore !== undefined && rawScore >= 1 && rawScore <= 10 ? rawScore : undefined
  const comment = typeof obj.comment === 'string' ? sanitizeText(obj.comment, 500) : ''
  if (!grade && score === undefined && !comment) return undefined
  return {
    ...(grade ? { grade } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(comment ? { comment } : {}),
    ...(Number.isFinite(obj.updatedAt) ? { updatedAt: Number(obj.updatedAt) } : {}),
  }
}

function parseSlot(raw: Record<string, unknown>, fallbackIndex: number): ImageSlot {
  if (!isSafeDataImage(raw.src ?? '')) throw Error('图片数据格式无效。')
  const src = String(raw.src ?? '')
  const prompt = typeof raw.prompt === 'string' ? sanitizeText(raw.prompt, 16000) : ''
  const label = typeof raw.label === 'string' ? sanitizeText(raw.label, 80) : undefined
  const revisedPrompt =
    typeof raw.revisedPrompt === 'string' ? sanitizeText(raw.revisedPrompt, 16000) : undefined
  const status = src ? 'ready' : 'error'
  const rawMeta = raw.meta && typeof raw.meta === 'object' ? (raw.meta as Record<string, unknown>) : undefined
  const meta: ImageMeta | undefined = rawMeta
    ? {
        ...(typeof rawMeta.model === 'string' ? { model: sanitizeText(rawMeta.model, 120) } : {}),
        ...(typeof rawMeta.group === 'string' ? { group: sanitizeText(rawMeta.group, 120) } : {}),
        ...(typeof rawMeta.size === 'string' && /^\d{2,5}x\d{2,5}$/.test(rawMeta.size) ? { size: rawMeta.size } : {}),
        ...(typeof rawMeta.quality === 'string' && VALID_QUALITIES.has(rawMeta.quality)
          ? { quality: rawMeta.quality as ImageMeta['quality'] }
          : {}),
        ...(typeof rawMeta.complexity === 'string' && VALID_COMPLEXITIES.has(rawMeta.complexity)
          ? { complexity: rawMeta.complexity as ImageMeta['complexity'] }
          : {}),
        ...(typeof rawMeta.format === 'string' && VALID_FORMATS.has(rawMeta.format)
          ? { format: rawMeta.format as ImageMeta['format'] }
          : {}),
        ...(typeof rawMeta.background === 'string' && VALID_BACKGROUNDS.has(rawMeta.background)
          ? { background: rawMeta.background as ImageMeta['background'] }
          : {}),
        ...(typeof rawMeta.inputFidelity === 'string' && VALID_FIDELITIES.has(rawMeta.inputFidelity)
          ? { inputFidelity: rawMeta.inputFidelity as ImageMeta['inputFidelity'] }
          : {}),
      }
    : undefined
  const feedback = parseFeedback(raw.feedback)
  return {
    id:
      typeof raw.id === 'string' && raw.id && raw.id.length <= 128
        ? raw.id
        : `slot-${fallbackIndex}-${crypto.randomUUID().slice(0, 8)}`,
    src,
    prompt,
    ...(label ? { label } : {}),
    ...(revisedPrompt ? { revisedPrompt } : {}),
    ...(Number.isFinite(raw.width) && Number(raw.width) > 0 && Number(raw.width) <= 16384
      ? { width: Math.round(Number(raw.width)) }
      : {}),
    ...(Number.isFinite(raw.height) && Number(raw.height) > 0 && Number(raw.height) <= 16384
      ? { height: Math.round(Number(raw.height)) }
      : {}),
    status,
    ...(!src && raw.status === 'generating' ? { error: '上次绘制已中断，请核对结果后再试。' } : {}),
    ...(typeof raw.error === 'string' && raw.error ? { error: sanitizeText(raw.error, 400) } : {}),
    ...(meta && Object.keys(meta).length ? { meta } : {}),
    ...(feedback ? { feedback } : {}),
  }
}

function parsePages(raw: unknown, allowEmpty = false): Page[] {
  if (!Array.isArray(raw) || raw.length > 200) throw Error('文档章节数量超出上限。')
  if (!raw.length) return allowEmpty ? [{ title: '', body: '' }] : (() => { throw Error('文档内容不能为空。') })()
  return raw.map((item) => {
    const p = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    return {
      title: clean(p.title ?? '', 180),
      body: clean(p.body ?? '', 60000, !allowEmpty),
    }
  })
}

function parseChart(raw: Record<string, unknown>): Chart {
  const mode = raw.mode === 'line' ? 'line' : 'bar'
  const unit = clean(raw.unit ?? '', 24)
  const names = array(raw.labels, 100).map((v) => clean(v, 80, true))
  const values = array(raw.values, 100).map(numberValue)
  if (names.length !== values.length) throw Error('图表项目与数值数量不一致。')
  return { kind: 'chart', mode, unit, labels: names, values }
}

function parseLegacyBoard(data: Record<string, unknown>): Board {
  const b = emptyBoard()
  // Legacy v1/v2 storyboard draft: salvage any completed images without video concepts.
  const frames = Array.isArray(data.frames) ? data.frames : []
  const salvaged: ImageSlot[] = []
  for (const [i, raw] of frames.entries()) {
    const f = raw as Record<string, unknown>
    if (isSafeDataImage(f?.src) && f.src) {
      salvaged.push(parseSlot({ src: f.src, prompt: f.prompt ?? '' }, i))
    }
  }
  if (salvaged.length) {
    for (let i = 0; i < salvaged.length; i += 12) addWork(b.works, typeof data.name === 'string' && data.name.trim() ? clean(data.name, 90) : '历史图片', {
      kind: 'image',
      images: salvaged.slice(i, i + 12),
      operation: 'import',
    })
  }
  if (Array.isArray(data.dialogue)) {
    b.dialogue = data.dialogue.slice(-40).map((l: Record<string, unknown>) => ({
      id: crypto.randomUUID(),
      role: l.role === 'user' ? 'user' : 'assistant',
      content: clean(l.content ?? '', 4800),
    }))
  }
  if (typeof data.draft === 'string') b.draft = clean(data.draft, 3600)
  return b
}

function parseWorkContent(w: Record<string, unknown>): Content | null {
  switch (w.kind) {
    case 'document':
    case 'novel':
      return {
        kind: 'document',
        subtype: w.kind === 'novel' || w.subtype === 'novel' ? 'novel' : 'document',
        pages: parsePages(w.pages, true),
        revision: Number.isSafeInteger(w.revision) && Number(w.revision) >= 1 ? Number(w.revision) : 1,
      }
    case 'image': {
      const safeOp: Image26Operation | 'import' | undefined =
        w.operation === 'generate' || w.operation === 'edit' || w.operation === 'variants' || w.operation === 'import'
          ? w.operation
          : undefined
      if (Array.isArray(w.images)) {
        if (w.images.length > 12) throw Error('单件作品超过 12 张图片，请先拆分。')
        const slots = w.images
          .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
          .map((s, i) => parseSlot(s, i))
        return slots.length ? { kind: 'image', images: slots, operation: safeOp } : null
      }
      if (w.frame && typeof w.frame === 'object') {
        const slot = parseSlot(w.frame as Record<string, unknown>, 0)
        return slot.src || slot.prompt ? { kind: 'image', images: [slot], operation: 'import' } : null
      }
      return null
    }
    case 'video': {
      // Gracefully salvage finished images from legacy video items rather than failing load.
      const film = w.film as { frames?: Record<string, unknown>[] } | undefined
      const slots = (film?.frames ?? [])
        .filter((f) => isSafeDataImage(f?.src) && !!f.src)
        .slice(0, 12)
        .map((f, i) => parseSlot({ src: f.src, prompt: f.prompt ?? '' }, i))
      return slots.length ? { kind: 'image', images: slots, operation: 'import' } : null
    }
    case 'slides':
      return { kind: 'slides', pages: parsePages(w.pages) }
    case 'table':
      return { kind: 'table', rows: tableRows(w.rows) }
    case 'chart':
      return parseChart(w)
    case 'html':
      return { kind: 'html', html: clean(w.html, 240000, true) }
    default:
      throw Error('画布包含未支持的作品类型。')
  }
}

function parseWorkEntry(
  w: Record<string, unknown>,
  seenIds: Set<string>,
  existingCodes: Set<string>,
  validContainers?: Set<string>
): Work | null {
  if (
    !w ||
    typeof w !== 'object' ||
    typeof w.id !== 'string' ||
    !w.id ||
    w.id.length > 128 ||
    seenIds.has(w.id) ||
    ![w.x, w.y].every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    Math.max(Math.abs(Number(w.x)), Math.abs(Number(w.y))) > 200000
  ) {
    throw Error('画布作品坐标或编号有误。')
  }
  const payload = parseWorkContent(w)
  if (!payload) return null
  seenIds.add(w.id)
  const title = clean(w.title, 90, true)
  const rawCode = typeof w.code === 'string' && /^[A-Z]{3}-\d{2,4}$/.test(w.code) ? w.code : ''
  const code = rawCode && !existingCodes.has(rawCode) ? rawCode : nextWorkCode([...existingCodes].map((c) => ({ code: c } as Work)), payload.kind)
  existingCodes.add(code)
  const sourceIds = Array.isArray(w.sourceIds)
    ? w.sourceIds.filter((s): s is string => typeof s === 'string').slice(0, 8)
    : undefined
  const containerId =
    typeof w.containerId === 'string' && validContainers?.has(w.containerId) ? w.containerId : undefined
  return {
    ...payload,
    id: w.id,
    code,
    title,
    x: Number(w.x),
    y: Number(w.y),
    ...(containerId ? { containerId } : {}),
    ...(sourceIds?.length ? { sourceIds } : {}),
    ...(Number.isFinite(w.updatedAt) ? { updatedAt: Number(w.updatedAt) } : {}),
  }
}

function parseContainers(raw: unknown): ImageContainer[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const codes = new Set<string>()
  const out: ImageContainer[] = []
  for (const item of raw.slice(0, 32)) {
    const c = item as Record<string, unknown>
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !c.id || c.id.length > 128 || seen.has(c.id)) continue
    if (![c.x, c.y].every((n) => typeof n === 'number' && Number.isFinite(n))) continue
    const clampedX = Math.max(-200000, Math.min(200000, Number(c.x)))
    const clampedY = Math.max(-200000, Math.min(200000, Number(c.y)))
    const title = sanitizeText(c.title, 90)
    if (!title) continue
    seen.add(c.id)
    const rawCode = typeof c.code === 'string' && /^GRP-\d{2,4}$/.test(c.code) && !codes.has(c.code)
      ? c.code
      : `GRP-${String(out.length + 1).padStart(2, '0')}`
    codes.add(rawCode)
    out.push({
      id: c.id,
      code: rawCode,
      title,
      x: clampedX,
      y: clampedY,
      ...(typeof c.width === 'number' && Number.isFinite(c.width) && c.width >= 240 && c.width <= 1800
        ? { width: Math.round(c.width) }
        : {}),
      ...(c.collapsed === true ? { collapsed: true } : {}),
      ...(Number.isFinite(c.updatedAt) ? { updatedAt: Number(c.updatedAt) } : {}),
    })
  }
  return out
}

const VALID_ARCHIVE_CATEGORIES = new Set<ArchiveCategory>(['character', 'scene', 'template'])

function parseArchiveSamples(raw: unknown): ArchiveSample[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: ArchiveSample[] = []
  for (const [i, item] of raw.slice(0, 12).entries()) {
    const s = item as Record<string, unknown>
    if (!s || typeof s !== 'object' || !isSafeDataImage(s.src) || !s.src) continue
    out.push({
      id: typeof s.id === 'string' && s.id && s.id.length <= 128 ? s.id : `sample-${i}-${crypto.randomUUID().slice(0, 8)}`,
      src: s.src,
      ...(typeof s.title === 'string' && s.title.trim() ? { title: sanitizeText(s.title, 90) } : {}),
      prompt: typeof s.prompt === 'string' ? sanitizeText(s.prompt, 16000) : '',
      ...(Number.isFinite(s.width) && Number(s.width) > 0 ? { width: Number(s.width) } : {}),
      ...(Number.isFinite(s.height) && Number(s.height) > 0 ? { height: Number(s.height) } : {}),
    })
  }
  return out.length ? out : undefined
}

function parseTemplates(raw: unknown, validWorkIds: Set<string>): PromptTemplate[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const codes = new Set<string>()
  const out: PromptTemplate[] = []
  for (const item of raw.slice(0, 48)) {
    const t = item as Record<string, unknown>
    if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !t.id || t.id.length > 128 || seen.has(t.id)) continue
    const name = sanitizeText(t.name, 80)
    const prompt = sanitizeText(t.prompt, 16000)
    const samples = parseArchiveSamples(t.samples)
    if (!name || (!prompt && !samples?.length)) continue
    seen.add(t.id)
    const code = typeof t.code === 'string' && /^TPL-\d{2,4}$/.test(t.code) && !codes.has(t.code)
      ? t.code
      : `TPL-${String(out.length + 1).padStart(2, '0')}`
    codes.add(code)
    const refWorkIds = Array.isArray(t.refWorkIds)
      ? [...new Set(t.refWorkIds.filter((id): id is string => typeof id === 'string' && validWorkIds.has(id)))].slice(0, 12)
      : []
    const rules = sanitizeText(t.rules, 2000)
    const notes = sanitizeText(t.notes, 1000)
    const category =
      typeof t.category === 'string' && VALID_ARCHIVE_CATEGORIES.has(t.category as ArchiveCategory)
        ? (t.category as ArchiveCategory)
        : undefined
    const folder = typeof t.folder === 'string' ? sanitizeText(t.folder, 48) : ''
    out.push({
      id: t.id,
      code,
      name,
      prompt,
      ...(category ? { category } : {}),
      ...(folder ? { folder } : {}),
      ...(samples ? { samples } : {}),
      ...(rules ? { rules } : {}),
      refWorkIds,
      ...(notes ? { notes } : {}),
      version: Number.isSafeInteger(t.version) && Number(t.version) >= 1 ? Number(t.version) : 1,
      ...(typeof t.x === 'number' && Number.isFinite(t.x) ? { x: Math.max(-200000, Math.min(200000, Number(t.x))) } : {}),
      ...(typeof t.y === 'number' && Number.isFinite(t.y) ? { y: Math.max(-200000, Math.min(200000, Number(t.y))) } : {}),
      updatedAt: Number.isFinite(t.updatedAt) ? Number(t.updatedAt) : Date.now(),
    })
  }
  return out
}

export function fromDraft(raw: unknown): Board {
  if (!raw || typeof raw !== 'object') return emptyBoard()
  const data = raw as Record<string, unknown>
  if (data.version !== 3 && data.version !== 4) {
    if ((data.version !== undefined && data.version !== 1 && data.version !== 2) || !Array.isArray(data.frames))
      throw Error('这是其他格式的工程，无法直接替换当前画布。')
    return parseLegacyBoard(data)
  }
  if (!Array.isArray(data.works) || data.works.length > 64 || !Array.isArray(data.dialogue)) {
    throw Error('无法读取这份画布。')
  }
  const b = emptyBoard()
  const containers = parseContainers(data.containers)
  if (containers.length) b.containers = containers
  const validContainers = new Set(containers.map((c) => c.id))
  const oldIds = new Set<string>()
  const usedCodes = new Set<string>()
  for (const item of data.works) {
    const parsed = parseWorkEntry(item as Record<string, unknown>, oldIds, usedCodes, validContainers)
    if (parsed) b.works.push(parsed)
  }
  if (Array.isArray(data.archiveFolders)) {
    const folders = [...new Set(data.archiveFolders.map((f) => sanitizeText(f, 48)).filter(Boolean))].slice(0, 32)
    if (folders.length) b.archiveFolders = folders
  }
  if (Array.isArray(data.trash)) {
    const trashIds = new Set<string>(oldIds)
    const trashCodes = new Set<string>(usedCodes)
    const trash: TrashItem[] = []
    for (const item of data.trash.slice(0, 48)) {
      const t = item as Record<string, unknown>
      if (!t || typeof t !== 'object' || !t.work || typeof t.work !== 'object') continue
      try {
        const parsed = parseWorkEntry(t.work as Record<string, unknown>, trashIds, trashCodes)
        if (!parsed) continue
        const g = t.group as Partial<NonNullable<TrashItem['group']>> | undefined
        const container = g && parseContainers([g.container])[0]
        const group =
          container &&
          g &&
          container.id === t.previousContainerId &&
          typeof g.batch === 'string' &&
          g.batch &&
          g.batch.length <= 128 &&
          Array.isArray(g.order) &&
          g.order.length <= 64 &&
          g.order.includes(parsed.id) &&
          g.order.every((id) => typeof id === 'string' && id.length <= 128)
            ? { batch: g.batch, order: [...new Set(g.order)], container }
            : undefined
        trash.push({
          ...(group ? { group } : {}),
          work: { ...parsed, containerId: undefined },
          removedAt: Number.isFinite(t.removedAt) ? Number(t.removedAt) : Date.now(),
          ...(typeof t.previousContainerId === 'string' ? { previousContainerId: t.previousContainerId } : {}),
        })
      } catch {
        // Ignore malformed trash entries instead of blocking board load.
      }
    }
    if (trash.length) b.trash = trash
  }
  // A temporarily removed reference must survive a reload and later restoration.
  const templates = parseTemplates(data.templates, new Set([...oldIds, ...(b.trash ?? []).map((t) => t.work.id)]))
  if (templates.length) b.templates = templates
  b.refs = Array.isArray(data.refs)
    ? Array.from(new Set<string>(data.refs.filter((id): id is string => typeof id === 'string' && oldIds.has(id)))).slice(0, 12)
    : []
  b.dialogue = (data.dialogue as Record<string, unknown>[]).slice(-60).map((l) => {
    const refs: ChatRef[] | undefined = Array.isArray(l.refs)
      ? l.refs
          .slice(0, 12)
          .flatMap((r): ChatRef[] => {
            const obj = r as Record<string, unknown>
            if (!obj || typeof obj !== 'object') return []
            const code = sanitizeText(obj.code, 24)
            const title = sanitizeText(obj.title, 90)
            const kind = VALID_KINDS.has(obj.kind as Work['kind']) ? (obj.kind as Work['kind']) : 'document'
            return code && title ? [{ code, title, kind }] : []
          })
      : undefined
    const tools: ToolTrace[] | undefined = Array.isArray(l.tools)
      ? l.tools.slice(0, 16).flatMap((t): ToolTrace[] => {
          const obj = t as Record<string, unknown>
          if (!obj || typeof obj !== 'object' || typeof obj.name !== 'string') return []
          const rawStatus = VALID_TRACE_STATUS.has(obj.status as ToolTrace['status'])
            ? (obj.status as ToolTrace['status'])
            : 'done'
          return [
            {
              id: typeof obj.id === 'string' && obj.id && obj.id.length <= 128 ? obj.id : crypto.randomUUID(),
              name: sanitizeText(obj.name, 64),
              brief: sanitizeText(obj.brief, 160),
              status: rawStatus === 'running' ? 'stopped' : rawStatus,
              ...(typeof obj.summary === 'string' ? { summary: sanitizeText(obj.summary, 240) } : {}),
              ...(typeof obj.meta === 'string' ? { meta: sanitizeText(obj.meta, 240) } : {}),
              ...(Array.isArray(obj.workIds)
                ? { workIds: obj.workIds.filter((id): id is string => typeof id === 'string' && id.length <= 128).slice(0, 12) }
                : {}),
            },
          ]
        })
      : undefined
    const rawTurnMeta = l.meta && typeof l.meta === 'object' ? (l.meta as Record<string, unknown>) : undefined
    const meta: TurnMeta | undefined = rawTurnMeta
      ? {
          ...(typeof rawTurnMeta.protocol === 'string' && VALID_PROTOCOLS.has(rawTurnMeta.protocol as NonNullable<TurnMeta['protocol']>)
            ? { protocol: rawTurnMeta.protocol as TurnMeta['protocol'] }
            : {}),
          ...(typeof rawTurnMeta.rounds === 'number' && Number.isFinite(rawTurnMeta.rounds) && rawTurnMeta.rounds > 0
            ? { rounds: Math.min(99, Math.round(rawTurnMeta.rounds)) }
            : {}),
          ...(typeof rawTurnMeta.elapsedMs === 'number' && Number.isFinite(rawTurnMeta.elapsedMs) && rawTurnMeta.elapsedMs >= 0
            ? { elapsedMs: Math.round(rawTurnMeta.elapsedMs) }
            : {}),
          ...(typeof rawTurnMeta.ttfbMs === 'number' && Number.isFinite(rawTurnMeta.ttfbMs) && rawTurnMeta.ttfbMs >= 0
            ? { ttfbMs: Math.round(rawTurnMeta.ttfbMs) }
            : {}),
          ...(typeof rawTurnMeta.context === 'number' && Number.isFinite(rawTurnMeta.context) && rawTurnMeta.context > 0
            ? { context: Math.round(rawTurnMeta.context) }
            : {}),
          ...(typeof rawTurnMeta.cacheHit === 'number' && Number.isFinite(rawTurnMeta.cacheHit) && rawTurnMeta.cacheHit >= 0
            ? { cacheHit: Math.min(100, Math.round(rawTurnMeta.cacheHit)) }
            : {}),
          ...(typeof rawTurnMeta.tokPerSec === 'number' && Number.isFinite(rawTurnMeta.tokPerSec) && rawTurnMeta.tokPerSec > 0
            ? { tokPerSec: Math.round(rawTurnMeta.tokPerSec) }
            : {}),
          ...(typeof rawTurnMeta.requestId === 'string' && /^[\w.-]{6,100}$/.test(rawTurnMeta.requestId)
            ? { requestId: rawTurnMeta.requestId }
            : {}),
        }
      : undefined
    return {
      id: typeof l.id === 'string' && l.id && l.id.length <= 128 ? l.id : crypto.randomUUID(),
      role: l.role === 'user' ? 'user' : 'assistant',
      content: sanitizeText(l.content ?? '', 12000),
      ...(Number.isFinite(l.at) ? { at: Number(l.at) } : {}),
      ...(refs?.length ? { refs } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(meta && Object.keys(meta).length ? { meta } : {}),
      ...(l.systemCallback === true ? { systemCallback: true } : {}),
    }
  })
  b.draft = sanitizeText(data.draft ?? '', 3600)
  if (typeof data.chatModelKey === 'string' && data.chatModelKey.length <= 320) {
    b.chatModelKey = data.chatModelKey
  }
  if (typeof data.imageModelKey === 'string' && data.imageModelKey.length <= 320) {
    b.imageModelKey = data.imageModelKey
  }
  if (typeof data.budget === 'number' && isDesktopBudget(data.budget)) b.budget = data.budget
  if (Array.isArray(data.favorites)) {
    b.favorites = [...new Set(data.favorites.filter((v): v is string =>
      typeof v === 'string' && v.length <= 720 && !containsCredential(v)))].slice(0, 256)
  }
  if (data.parameters && typeof data.parameters === 'object') {
    b.parameters = Object.fromEntries(Object.entries(data.parameters)
      .filter(([k, v]) => k.startsWith('["chat",') && k.length <= 720 && !containsCredential(k) &&
        typeof v === 'string' && /^(?:none|minimal|low|medium|high|xhigh|max)?$/.test(v))
      .slice(-256))
  }
  return b
}
