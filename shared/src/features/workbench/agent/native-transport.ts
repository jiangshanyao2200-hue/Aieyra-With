import { containsCredential } from '../intents'
import type { Progress } from '../progress'
import type { Model } from '../session'
import {
  isHtmlResponse,
  pauseAbortable,
  retryAfterMs,
  type NativeStreamHooks,
  type NativeToolOutput,
  type RetryNote,
} from './native-tools'

const EXTERNAL_RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504, 529])

function isRetryableNativeResponse(response: Response, external: boolean): boolean {
  const status = response.status
  if (external) return EXTERNAL_RETRYABLE_STATUS.has(status)
  // First-party endpoints: only auto-retry when the server confirms a safe pre-billing rejection (never double-bill ambiguous 500/502/504).
  if (response.headers.get('X-Workbench-Retryable') === '1') {
    return status === 429 || status === 502 || status === 503 || status === 504 || status === 529
  }
  return (status === 429 || status === 503) && response.headers.has('Retry-After')
}

export type GuardLike = {
  signal: AbortSignal
  expired: () => boolean
  reason: () => 'idle' | 'total' | undefined
  pulse: (ms?: number) => void
  close: () => void
}

export type DispatchedResponse = {
  response: Response
  requestId?: string
  startedAt: number
  retries: RetryNote[]
}

export async function fetchNativeStream(opts: {
  send: (signal: AbortSignal) => Promise<Response>
  model: Model
  hasImages: boolean
  task: Progress
  parentSignal: AbortSignal
  guard: GuardLike
  protocolLabel: string
  htmlErrorMessage: string
  maxRetries?: number
  onRetry?: NativeStreamHooks['onRetry']
}): Promise<DispatchedResponse> {
  const { send, model, hasImages, task, parentSignal, guard, protocolLabel, htmlErrorMessage, maxRetries = 2, onRetry } = opts
  const retries: RetryNote[] = []
  let response: Response | undefined
  let startedAt = Date.now()

  while (true) {
    startedAt = Date.now()
    task.begin(model, '对话', hasImages ? '正在读图' : '已发送请求', retries.length > 0)
    try {
      response = await send(guard.signal)
    } catch (err) {
      // Only auto-retry instant pre-connect drops (<2.5s) so post-dispatch network drops never double-bill.
      const fastDrop =
        err instanceof TypeError && !parentSignal.aborted && !guard.expired() && Date.now() - startedAt < 2500
      if (fastDrop && retries.length < maxRetries) {
        const attempt = retries.length + 1
        const waitMs = Math.round((attempt === 1 ? 1200 : 2600) + Math.random() * 350)
        const note: RetryNote = { attempt, waitMs, reason: '网络连接波动' }
        retries.push(note)
        onRetry?.(note)
        task.note(`网络连接波动，${(waitMs / 1000).toFixed(1)} 秒后自动重试（${attempt}/${maxRetries}）`)
        await pauseAbortable(waitMs, guard.signal)
        continue
      }
      throw err
    }

    if (!response.ok && isRetryableNativeResponse(response, !!model.external) && retries.length < maxRetries) {
      const attempt = retries.length + 1
      const waitMs =
        retryAfterMs(response.headers.get('Retry-After')) ??
        Math.round((attempt === 1 ? 1200 : 2800) + Math.random() * 400)
      void response.body?.cancel().catch(() => {})
      const note: RetryNote = { attempt, status: response.status, waitMs, reason: `HTTP ${response.status}` }
      retries.push(note)
      onRetry?.(note)
      task.note(`上游暂忙（HTTP ${response.status}），${(waitMs / 1000).toFixed(1)} 秒后自动重试（${attempt}/${maxRetries}）`)
      await pauseAbortable(waitMs, guard.signal)
      continue
    }
    break
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    const clean = detail && !containsCredential(detail) ? detail.replaceAll(/\s+/g, ' ').slice(0, 180) : ''
    const err = new Error(
      `${protocolLabel} 请求失败（HTTP ${response.status}${retries.length ? ` · 已自动重试 ${retries.length} 次` : ''}）${clean ? `：${clean}` : ''}`
    ) as Error & { status?: number }
    err.status = response.status
    throw err
  }

  if (isHtmlResponse(response)) {
    void response.body?.cancel().catch(() => {})
    throw new Error(htmlErrorMessage)
  }

  const rawReqId = response.headers.get('X-Oneapi-Request-Id') || response.headers.get('X-Request-Id')
  task.acknowledge(rawReqId)
  const requestId = rawReqId && /^[\w.-]{6,100}$/.test(rawReqId) ? rawReqId : undefined

  return {
    response,
    requestId,
    startedAt,
    retries,
  }
}

export function createSafeStreamHooks(
  guardSignal: AbortSignal,
  hooks: NativeStreamHooks,
  startedAt: number
): { safeHooks: NativeStreamHooks; getTtfbMs: () => number | undefined; getGenMs: () => number | undefined } {
  let streamDirty = false
  let firstStreamAt: number | undefined
  let ttfbMs: number | undefined
  const markFirstByte = () => {
    if (firstStreamAt === undefined) {
      firstStreamAt = Date.now()
      ttfbMs = Math.max(1, firstStreamAt - startedAt)
    }
  }
  const safeHooks: NativeStreamHooks = {
    onActivity: () => {
      markFirstByte()
      if (!guardSignal.aborted) hooks.onActivity?.()
    },
    onThinking: (text) => {
      markFirstByte()
      if (guardSignal.aborted || !text) return
      if (containsCredential(text.length > 512 ? text.slice(-512) : text)) return
      hooks.onThinking?.(text)
    },
    onCommentary: (t) => {
      markFirstByte()
      if (!guardSignal.aborted && !containsCredential(t)) hooks.onCommentary?.(t)
    },
    onDraft: (raw) => {
      markFirstByte()
      if (guardSignal.aborted || streamDirty) return
      if (containsCredential(raw.length > 512 ? raw.slice(-512) : raw)) {
        streamDirty = true
        return
      }
      hooks.onDraft?.(raw)
    },
    onAnswer: (text) => {
      markFirstByte()
      if (!guardSignal.aborted && !containsCredential(text.length > 512 ? text.slice(-512) : text)) {
        hooks.onAnswer?.(text)
      }
    },
  }
  return {
    safeHooks,
    getTtfbMs: () => ttfbMs,
    getGenMs: () => (firstStreamAt === undefined ? undefined : Math.max(1, Date.now() - firstStreamAt)),
  }
}

const FOLDED_PREFIX = '{"folded":true,'
const DATA_IMAGE_PREFIX = 'data:image/'
const IMAGE_CHAR_EQUIV = 2800

export function foldBulkyToolOutput(raw: string): string | undefined {
  if (raw.length < 1600 || raw.startsWith(FOLDED_PREFIX)) return undefined
  // Preserve error diagnostics, diffs and verification receipts so bug fixing stays exact.
  if (/"error"\s*:|"diff"\s*:|"verification"\s*:/.test(raw)) return undefined
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const result = (parsed.result && typeof parsed.result === 'object' ? parsed.result : {}) as Record<string, unknown>
    let snippetSource: string
    if (typeof result.text === 'string') snippetSource = result.text
    else if (typeof result.output === 'string') snippetSource = result.output
    else snippetSource = JSON.stringify(result)
    const head = snippetSource.slice(0, 220).replaceAll(/\s+/g, ' ').trim()
    const folded = JSON.stringify({
      folded: true,
      tool: parsed.tool,
      ...(parsed.path ? { path: parsed.path } : {}),
      ...(parsed.command ? { command: parsed.command } : {}),
      ...(typeof result.lines === 'number' ? { lines: result.lines } : {}),
      ...(typeof result.bytes === 'number' ? { bytes: result.bytes } : {}),
      ...(typeof result.code === 'number' ? { code: result.code } : {}),
      originalChars: raw.length,
      preview: head,
      note: '旧工具长输出已微压缩以节省上下文，如需具体行请用 look 重新读取',
    })
    return folded.length + 120 < raw.length ? folded : undefined
  } catch {
    const head = raw.slice(0, 200).replaceAll(/\s+/g, ' ').trim()
    const folded = JSON.stringify({
      folded: true,
      originalChars: raw.length,
      preview: head,
      note: '旧工具长输出已微压缩',
    })
    return folded.length + 120 < raw.length ? folded : undefined
  }
}

function measureContentPart(part: unknown): { chars: number; images: number; wireBytes: number } {
  if (!part || typeof part !== 'object') {
    const len = typeof part === 'string' ? part.length : 0
    return { chars: len, images: 0, wireBytes: len }
  }
  const obj = part as Record<string, unknown>
  if (obj.type === 'input_image' && typeof obj.image_url === 'string' && obj.image_url.startsWith(DATA_IMAGE_PREFIX)) {
    return { chars: IMAGE_CHAR_EQUIV, images: 1, wireBytes: obj.image_url.length + 48 }
  }
  const nestedUrl =
    obj.type === 'image_url' && obj.image_url && typeof obj.image_url === 'object'
      ? (obj.image_url as { url?: unknown }).url
      : undefined
  if (typeof nestedUrl === 'string' && nestedUrl.startsWith(DATA_IMAGE_PREFIX)) {
    return { chars: IMAGE_CHAR_EQUIV, images: 1, wireBytes: nestedUrl.length + 48 }
  }
  const len = JSON.stringify(part).length
  return { chars: len, images: 0, wireBytes: len }
}

export function measureHistoryStats(history: unknown[]): { items: number; chars: number; images: number; wireBytes: number } {
  let chars = 0
  let images = 0
  let wireBytes = 0
  for (const item of history) {
    if (typeof item === 'string') {
      chars += item.length
      wireBytes += item.length
      continue
    }
    if (item && typeof item === 'object' && Array.isArray((item as { content?: unknown }).content)) {
      const obj = item as { content: unknown[] }
      for (const part of obj.content) {
        const m = measureContentPart(part)
        chars += m.chars
        images += m.images
        wireBytes += m.wireBytes
      }
      chars += 32
      wireBytes += 32
      continue
    }
    const len = JSON.stringify(item).length
    chars += len
    wireBytes += len
  }
  return { items: history.length, chars, images, wireBytes }
}

function hasInlineImage(item: unknown): boolean {
  if (!item || typeof item !== 'object' || !Array.isArray((item as { content?: unknown }).content)) return false
  for (const part of (item as { content: unknown[] }).content) {
    if (!part || typeof part !== 'object') continue
    const p = part as Record<string, unknown>
    if (p.type === 'input_image' && typeof p.image_url === 'string' && p.image_url.startsWith(DATA_IMAGE_PREFIX)) {
      return true
    }
    const chatUrl =
      p.type === 'image_url' && p.image_url && typeof p.image_url === 'object'
        ? (p.image_url as { url?: unknown }).url
        : undefined
    if (typeof chatUrl === 'string' && chatUrl.startsWith(DATA_IMAGE_PREFIX)) return true
  }
  return false
}

function foldOldImagesInItem(
  obj: Record<string, unknown>,
  kind: 'responses' | 'chat-tools'
): { item: unknown; compacted: number; savedChars: number } {
  if (!Array.isArray(obj.content)) return { item: obj, compacted: 0, savedChars: 0 }
  let compacted = 0
  let savedChars = 0
  const hasDigestText = obj.content.some((part) => {
    if (!part || typeof part !== 'object') return false
    const text = (part as { text?: unknown }).text
    return typeof text === 'string' && /(?:图片摘要|摘要：|本次 @ 引用详情)/.test(text)
  })
  const placeholder = hasDigestText
    ? '[早期图片像素已卸载，保留上方图片摘要以节省上下文；如需重看细节请重新调用看图工具]'
    : '[早期图片已折叠以节省上下文与流量，如需复查请重新调用看图工具]'
  const nextParts: unknown[] = []
  let emittedPlaceholder = false
  for (const part of obj.content) {
    if (!part || typeof part !== 'object') {
      nextParts.push(part)
      continue
    }
    const p = part as Record<string, unknown>
    const isRespImg =
      p.type === 'input_image' && typeof p.image_url === 'string' && p.image_url.startsWith(DATA_IMAGE_PREFIX)
    const chatUrl =
      p.type === 'image_url' && p.image_url && typeof p.image_url === 'object'
        ? (p.image_url as { url?: unknown }).url
        : undefined
    const isChatImg = typeof chatUrl === 'string' && chatUrl.startsWith(DATA_IMAGE_PREFIX)
    if (!isRespImg && !isChatImg) {
      nextParts.push(part)
      continue
    }
    compacted++
    savedChars += isRespImg ? String(p.image_url).length : String(chatUrl).length
    if (!emittedPlaceholder) {
      emittedPlaceholder = true
      nextParts.push({
        type: kind === 'responses' ? 'input_text' : 'text',
        text: placeholder,
      })
    }
  }
  return compacted > 0 ? { item: { ...obj, content: nextParts }, compacted, savedChars } : { item: obj, compacted: 0, savedChars: 0 }
}

// Codex-CLI-style rolling visual eviction: unload base64 pixels from older visual items
// while preserving the accompanying text image digests so multi-round vision never blows up context.
export function evictPriorImagesInHistory(
  history: unknown[],
  kind: 'responses' | 'chat-tools',
  keepRecentVisualItems = 1
): { next: unknown[]; compacted: number; savedChars: number } {
  const visualIndices: number[] = []
  for (let i = 0; i < history.length; i++) {
    if (hasInlineImage(history[i])) visualIndices.push(i)
  }
  const evictCount = visualIndices.length - Math.max(0, keepRecentVisualItems)
  if (evictCount <= 0) return { next: history, compacted: 0, savedChars: 0 }
  const toEvict = new Set(visualIndices.slice(0, evictCount))
  let compacted = 0
  let savedChars = 0
  const next = history.map((item, idx) => {
    if (!toEvict.has(idx) || !item || typeof item !== 'object') return item
    const folded = foldOldImagesInItem(item as Record<string, unknown>, kind)
    compacted += folded.compacted
    savedChars += folded.savedChars
    return folded.item
  })
  return { next: compacted > 0 ? next : history, compacted, savedChars }
}

export function microCompactHistoryItems(
  history: unknown[],
  kind: 'responses' | 'chat-tools',
  keepTail = 12,
  keepVisualItems = 1
): { next: unknown[]; compacted: number; savedChars: number } {
  const textCutoff = history.length - keepTail
  const imageCutoff = history.length - Math.min(keepTail, 4)
  const evicted = evictPriorImagesInHistory(history, kind, keepVisualItems)
  let compacted = evicted.compacted
  let savedChars = evicted.savedChars
  const base = evicted.next
  if (textCutoff <= 1 && imageCutoff <= 1) return { next: base, compacted, savedChars }
  const next = base.map((item, idx) => {
    if (!item || typeof item !== 'object') return item
    const obj = item as Record<string, unknown>
    if (idx < imageCutoff && Array.isArray(obj.content)) {
      const foldedImg = foldOldImagesInItem(obj, kind)
      if (foldedImg.compacted > 0) {
        compacted += foldedImg.compacted
        savedChars += foldedImg.savedChars
        return foldedImg.item
      }
    }
    if (idx >= textCutoff) return item
    if (kind === 'responses' && obj.type === 'function_call_output' && typeof obj.output === 'string') {
      const folded = foldBulkyToolOutput(obj.output)
      if (!folded) return item
      compacted++
      savedChars += obj.output.length - folded.length
      return { ...obj, output: folded }
    }
    if (kind === 'chat-tools' && obj.role === 'tool' && typeof obj.content === 'string') {
      const folded = foldBulkyToolOutput(obj.content)
      if (!folded) return item
      compacted++
      savedChars += obj.content.length - folded.length
      return { ...obj, content: folded }
    }
    return item
  })
  return { next: compacted > 0 ? next : history, compacted, savedChars }
}

export function formatCompactContinuation(outputs: NativeToolOutput[]): string {
  const lines = outputs.map((out) => {
    const safe = containsCredential(out.output) ? JSON.stringify({ error: '跳过了疑似包含凭据的输出' }) : out.output
    const clipped = safe.length > 2600 ? `${safe.slice(0, 1100)}\n…\n${safe.slice(-1100)}` : safe
    return `- ${out.name}: ${clipped}`
  })
  return `最近一步工具已完成，请基于以上交接摘要与以下最新回执继续推进或总结交付：\n${lines.join('\n')}`
}
