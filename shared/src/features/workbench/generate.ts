import { PortalError } from '../home/portal-api'
import { containsCredential } from './intents'
import {
  backupModel,
  deadline,
  type Progress,
  type Monitor,
  type Phase,
} from './progress'
import { direct } from './provider'
import type { Kind, Message, Model, Turn } from './session'

type Request = {
  kind: Kind
  model: Model
  messages?: Message[]
  effort?: string
  picture?: string
  morePictures?: string[]
  search?: boolean
  autoSearch?: boolean
  readPages?: boolean
  style?: 'eyra'
  prompt?: string
  size?: string
  quality?: string
  format?: string
  complexity?: string
  background?: string
  inputFidelity?: string
  moderation?: string
  cacheKey?: string
}

export function stableCacheKey(seed?: string): string | undefined {
  if (!seed) return undefined
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5 ^ 0x9e3779b9
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (ch + i), 0x01000193) >>> 0
  }
  return `wb-${h1.toString(36)}-${h2.toString(36)}`
}
type Result = Pick<
  Turn,
  'content' | 'picture' | 'usage' | 'sources' | 'verifiedSearch'
>
type Usage = {
  prompt_tokens?: number
  completion_tokens?: number
  input_tokens?: number
  output_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
  input_tokens_details?: { cached_tokens?: number }
  prompt_cache_hit_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}
type StreamUpdate = (text: string, thinking: boolean, phase?: Phase) => void
type MessagePart = { type?: string; text?: string; thought?: boolean }
type SearchItem = { type?: string; action?: { query?: unknown; queries?: unknown[] } }
type Frame = {
  item?: SearchItem
  type?: string
  error?: { message?: string }
  message?: string | { usage?: Usage; content?: MessagePart[] }
  content?: MessagePart[]
  content_block?: { type?: string; name?: string; text?: string }
  candidates?: {
    content?: { parts?: MessagePart[] }
    finishReason?: string
    groundingMetadata?: {webSearchQueries?:unknown[]}
    grounding_metadata?: {web_search_queries?:unknown[]}
    urlContextMetadata?: unknown
    url_context_metadata?: unknown
  }[]
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    thoughtsTokenCount?: number
    cachedContentTokenCount?: number
  }
  success?: boolean
  choices?: {
    server_tool_event?: {type?:string;action?:{type?:string;queries?:string[]};call?:{action?:{type?:string;queries?:string[]}}}
    delta?: { content?: string; reasoning_content?: string }
    message?: { content?: string }
    finish_reason?: string
  }[]
  data?: { b64_json?: string; url?: string; revised_prompt?: string }[]
  usage?: Usage
  delta?: string | { type?: string; text?: string; stop_reason?: string }
  response?: { usage?: Usage; output?: Frame['output']; status?: string; error?: { message?: string } }
  output?: (SearchItem & { content?: { text?: string }[] })[]
}
export function externalLink(value: unknown, limit = 2048) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    !/^https:\/\/[^\s\\]+$/iu.test(value)
  ) {
    return
  }
  try {
    const url = new URL(value)
    if (
      !url.username &&
      !url.password &&
      url.protocol === 'https:' &&
      url.hostname &&
      !url.port
    ) {
      return url.href
    }
  } catch {
    /* discard invalid links */
  }
}
function addSource(result: Result, value: unknown) {
  const link = externalLink(value)
  if (!link || containsCredential(link)) return
  const links = result.sources ?? []
  if (links.length < 12 && !links.includes(link)) {
    result.sources = [...links, link]
  }
}
function annotations(data: unknown, result: Result) {
  if (!data || typeof data !== 'object') return
  const item = data as Record<string, unknown>
  if (
    item.type === 'response.web_search_call.completed' ||
    (item.type === 'web_search_call' && item.status === 'completed')
  ) {
    result.verifiedSearch = true
    const action = item.action as { sources?: { url?: string }[] } | undefined
    if (Array.isArray(action?.sources)) {
      for (const source of action.sources.slice(0, 12)) {
        addSource(result, source?.url)
      }
    }
  }
  if (
    item.type === 'url_citation' ||
    item.type === 'web_search_result_location' ||
    item.type === 'web_search_result'
  ) {
    const cite = (item.url_citation ?? item) as { url?: unknown }
    addSource(result, cite?.url)
  }
  if (
    item.type === 'web_search_tool_result_error' ||
    item.type === 'web_search_tool_request_error'
  ) {
    throw new Error('检索服务未完成搜索，请稍后再试。')
  }
  if ((item.type==='call_completed'||item.type==='call_finished'||item.type==='deepseek_web_search'||item.type==='deepseek_read_url')&&item.status==='completed') {
    const page=item.page as {url?:unknown}|undefined
    if(page)addSource(result,page.url)
    if(Array.isArray(item.sources))for(const source of item.sources.slice(0,12))addSource(result,source?.url)
    if(result.sources?.length)result.verifiedSearch=true
  }
  const context=(item.urlContextMetadata??item.url_context_metadata) as Record<string,unknown>|undefined
  const retrieved=context?.urlMetadata??context?.url_metadata
  if(Array.isArray(retrieved)){for(const page of retrieved.slice(0,12)){
    if((page?.urlRetrievalStatus??page?.url_retrieval_status)!=='URL_RETRIEVAL_STATUS_SUCCESS')continue
    addSource(result,page?.retrievedUrl??page?.retrieved_url)
    if(result.sources?.length)result.verifiedSearch=true
  }}
  const grounding = (item.groundingMetadata ?? item.grounding_metadata) as
    Record<string, unknown> | undefined
  if (grounding) {
    const queries = grounding.webSearchQueries ?? grounding.web_search_queries
    if (
      Array.isArray(queries) &&
      queries.some((q) => typeof q === 'string' && q.trim())
    ) {
      result.verifiedSearch = true
    }
    const chunks = grounding.groundingChunks ?? grounding.grounding_chunks
    if (Array.isArray(chunks)) {
      for (const group of chunks.slice(0, 16)) {
        addSource(result, group?.web?.uri)
      }
    }
  }
  const tool = item.server_tool_use as
    { web_search_requests?: number; tool_search?:number; tool_image_search?:number; tool_fetch?:number } | undefined
  if((tool?.tool_search??0)>0 || (tool?.tool_image_search??0)>0 || (tool?.tool_fetch??0)>0)result.verifiedSearch=true
  if (
    typeof tool?.web_search_requests === 'number' &&
    tool.web_search_requests > 0
  ) {
    result.verifiedSearch = true
  }
}
function nativeText(f: Frame) {
  const parts = f.candidates?.[0]?.content?.parts
  if (Array.isArray(parts)) {
    return parts
      .filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
  }
  if (Array.isArray(f.content)) {
    return f.content
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('')
  }
  const output = f.output ?? f.response?.output
  if (Array.isArray(output)) {
    return output
      .flatMap((x) =>
        Array.isArray(x.content) ? x.content.map((v) => v.text ?? '') : []
      )
      .join('')
  }
  return ''
}
function mergeUsage(frame: Frame, result: Result) {
  const g = frame.usageMetadata
  if (g) {
    result.usage = {
      input: g.promptTokenCount ?? 0,
      output: (g.candidatesTokenCount ?? 0) + (g.thoughtsTokenCount ?? 0),
      cached: g.cachedContentTokenCount,
    }
    return
  }
  const u =
    frame.usage ??
    frame.response?.usage ??
    (typeof frame.message === 'object' ? frame.message?.usage : undefined)
  if (!u) return
  const now = usageOf(u)
  const prev = result.usage
  result.usage = {
    input:
      u.input_tokens !== undefined || u.prompt_tokens !== undefined
        ? now.input
        : (prev?.input ?? 0),
    output: u.output_tokens ?? u.completion_tokens ?? prev?.output ?? 0,
    cached: now.cached ?? prev?.cached,
  }
}
function collectSources(frame: Frame, result: Result) {
  const stack: unknown[] = [frame]
  let remaining = 180
  while (stack.length && remaining-- > 0) {
    const x = stack.pop()
    if (!x || typeof x !== 'object') continue
    annotations(x, result)
    if (Array.isArray(x)) {
      stack.push(...x.slice(0, 32))
      continue
    }
    for (const k of [
      'candidates',
      'content_block',
      'citation',
      'citations',
      'usage',
      'item',
      'annotation',
      'annotations',
      'server_tool_calls',
      'server_tool_event',
      'call',
      'calls',
      'choices',
      'message',
      'delta',
      'response',
      'output',
      'content',
    ]) {
      const v = (x as Record<string, unknown>)[k]
      if (v && typeof v === 'object') stack.push(v)
    }
  }
}
const interrupted = '连接提前结束，已保留收到的内容。'

function cleanReason(raw: string): string {
  const text = raw.replaceAll(/\s+/g, ' ').trim()
  if (!text || containsCredential(text)) return ''
  return text.slice(0, 110)
}

function diagnosticTag(status?: number, reason = '', requestId?: string | null, retries = 0): string {
  const parts: string[] = []
  if (status && status >= 400) parts.push(`HTTP ${status}`)
  const safe = cleanReason(reason)
  if (safe) parts.push(safe)
  if (requestId && /^[\w.-]{6,100}$/.test(requestId)) parts.push(`请求号 ${requestId}`)
  if (retries > 0) parts.push(`已自动重试 ${retries} 次`)
  return parts.length ? `（${parts.join(' · ')}）` : ''
}

function fail(status: number, reason = '', requestId?: string | null, retries = 0): never {
  let message = '生成失败，请稍后再试'
  if (status === 401) message = '登录已失效，请重新登录'
  else if (status === 409) message = '分组信息发生变化，请刷新列表后再试'
  else if (status === 429) message = '请求较多或触发限流，请稍后再试'
  else if (
    status === 413 ||
    /context_length|maximum context|context window|上下文.{0,4}(超过|过长)/i.test(
      reason
    )
  ) {
    message = '上下文过长，请压缩会话或新建对话'
  } else if (/quota|balance|额度|余额/i.test(reason)) {
    message = '账户额度不足，请核对余额'
  } else if (status === 403) message = '分组或模型不可用，请刷新列表后重选'
  else if (/web.search|search.options/i.test(reason)) {
    message = '当前通道不支持这种检索方式，请切换模型'
  } else if (/reasoning|effort/i.test(reason)) {
    message = '该模型不支持当前推理强度，请选「默认」'
  } else if (/vision|image input|unsupported edit/i.test(reason)) {
    message = '此模型暂不支持该图片操作，请重新选择'
  } else if (/images endpoint requires an image model/i.test(reason)) {
    message = '当前中转渠道暂不支持该图生图或改图模型路由，请切换生图模型或改用文生图'
  } else if (/unsupported size/i.test(reason)) {
    message = '此分组不支持该画幅，请重新选择'
  } else if (status === 400) message = '请检查模型参数和输入长度'
  else if (status === 504) message = '上游模型网关响应超时，请稍后再试或切换分组'
  else if (status >= 500) {
    message = '模型服务暂时不可用，请稍后再试或切换分组'
  }
  const detail = status === 401 ? '' : diagnosticTag(status, reason, requestId, retries)
  throw new PortalError(`${message}${detail}。`, undefined, status)
}
function usageOf(u: Usage): NonNullable<Turn['usage']> {
  return {
    input:
      u.prompt_tokens ??
      (u.input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0),
    output: u.completion_tokens ?? u.output_tokens ?? 0,
    cached:
      u.prompt_tokens_details?.cached_tokens ??
      u.input_tokens_details?.cached_tokens ??
      u.prompt_cache_hit_tokens ??
      u.cache_read_input_tokens,
  }
}
export function safePicture(src: string) {
  if (typeof src !== 'string' || !src || src.length > 28 * 1024 * 1024) return
  if (src.startsWith('https://')) return externalLink(src, 8192)
  const data = src.replace(/^data:image\/(?:png|webp|jpe?g);base64,/i, '')
  let type = ''
  if (data.startsWith('iVBORw0KGgo')) type = 'png'
  else if (data.startsWith('/9j/')) type = 'jpeg'
  else if (data.startsWith('UklGR')) type = 'webp'
  if (type && /^[a-zA-Z0-9+/]+={0,2}$/.test(data)) {
    return `data:image/${type};base64,${data}`
  }
}

// Lines can split anywhere in a UTF-8 sequence. Only completed SSE events
// count as answers, never an EOF in the middle of a generation.
export async function streamText(
  response: Response,
  update: StreamUpdate,
  task?: Progress,
  signal?: AbortSignal,
  onProgress?: () => void
) {
  if (!response.body) throw new Error(interrupted)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const abort = () => {
    void reader.cancel().catch(() => {})
  }
  signal?.addEventListener('abort', abort, { once: true })
  let tail: ReturnType<typeof setTimeout> | undefined
  let eof = false
  let buffer = '',
    event = '',
    done = false,
    finished = false,
    expectsTerminal = false,
    truncated = false,
    total = 0
  const result: Result = { content: '' }
  function parse() {
    const data = event.trim()
    event = ''
    if (!data || done) return
    if (data === '[DONE]') {
      done = true
      return
    }
    const frame = JSON.parse(data) as Frame
    if (
      frame.error ||
      frame.type === 'response.failed' ||
      frame.type === 'response.error' ||
      frame.type === 'error'
    ) {
      fail(502, frame.error?.message ?? frame.response?.error?.message)
    }
    collectSources(frame, result)
    task?.found(result.sources)
    if (task && frame.item?.type === 'web_search_call') {
      const action = frame.item.action
      const query = action?.query ?? (Array.isArray(action?.queries) ? action.queries[0] : undefined)
      if (typeof query === 'string' && !containsCredential(query)) {
        task.query(query.replaceAll(/\s+/g, ' ').trim().slice(0, 160))
      }
    }
    const choice = frame.choices?.[0]
    const toolEvent = choice?.server_tool_event
    if(toolEvent?.type==='call_started'){
      const action=toolEvent.action??toolEvent.call?.action
      const q=action?.queries?.[0]
      if(typeof q==='string' && !containsCredential(q))task?.query(q.slice(0,160))
      if(action?.type==='read_link'||action?.type==='open_page')task?.note('正在读取网页')
      else task?.activity('正在搜索')
    }else if(toolEvent?.type==='call_finished'||toolEvent?.type==='call_completed'){
      task?.activity('整理来源')
    }
    const candidate = frame.candidates?.[0]
    const queries=candidate?.groundingMetadata?.webSearchQueries??candidate?.grounding_metadata?.web_search_queries
    if(Array.isArray(queries)&&typeof queries[0]==='string'&&!containsCredential(queries[0])){
      task?.query(queries[0].replaceAll(/\s+/g,' ').trim().slice(0,160))
    }
    if(candidate && (queries?.length||candidate.urlContextMetadata||candidate.url_context_metadata)&&result.sources?.length)task?.activity('整理来源')
    const delta = typeof frame.delta === 'object' ? frame.delta : undefined
    if (
      frame.type?.startsWith('response.') ||
      frame.type === 'message_start' ||
      frame.type?.startsWith('content_block_') ||
      candidate
    ) {
      expectsTerminal = true
    }
    if (
      frame.type === 'response.completed' ||
      frame.type === 'message_stop' ||
      choice?.finish_reason ||
      candidate?.finishReason
    ) {
      finished = true
    }
    if (
      frame.type === 'response.incomplete' ||
      frame.response?.status === 'incomplete' ||
      ['length', 'content_filter', 'tool_calls', 'function_call'].includes(
        choice?.finish_reason ?? ''
      ) ||
      (candidate?.finishReason && candidate.finishReason !== 'STOP') ||
      ['max_tokens', 'refusal', 'tool_use'].includes(delta?.stop_reason ?? '')
    ) {
      truncated = true
    }
    mergeUsage(frame, result)
    if (
      frame.type === 'response.completed' ||
      frame.type === 'message_stop' ||
      frame.type === 'response.incomplete'
    ) {
      done = true
    } else if (choice?.finish_reason || candidate?.finishReason) {
      // Gemini may send grounding and usage after STOP. Some gateways keep sending heartbeats.
      // Allow the final usage frame, but never stall long after finish.
      if (!tail) tail = setTimeout(abort, 800)
    }
    if (choice?.finish_reason && frame.usage) done = true
    if (finished && !choice && frame.usage) done = true
    let chunk = choice?.delta?.content ?? choice?.message?.content
    if (
      frame.type === 'response.output_text.delta' &&
      typeof frame.delta === 'string'
    ) {
      chunk = frame.delta
    } else if (
      frame.type === 'content_block_delta' &&
      delta?.type === 'text_delta'
    ) {
      chunk = delta.text
    } else if (
      frame.type === 'content_block_start' &&
      frame.content_block?.type === 'text'
    ) {
      chunk = frame.content_block.text
    } else if (
      candidate ||
      (!result.content && frame.type === 'response.completed')
    ) {
      chunk = nativeText(frame)
    }
    if (typeof chunk === 'string' && chunk) {
      if (result.content.length + chunk.length > 2 * 1024 * 1024) {
        throw new Error('本次输出过长，已停止接收。')
      }
      result.content += chunk
      onProgress?.()
      task?.activity('正在回答', result.content.length)
      update(result.content, false)
    } else {
      let phase: Phase | undefined
      if (
        frame.type === 'response.web_search_call.searching' ||
        frame.type === 'response.web_search_call.in_progress' ||
        frame.content_block?.name === 'web_search'
      ) {
        phase = '正在搜索'
      } else if (
        frame.type === 'response.web_search_call.completed' ||
        frame.content_block?.type === 'web_search_tool_result' ||
        frame.type === 'response.output_text.annotation.added'
      ) {
        phase = '整理来源'
      } else if (
        frame.type === 'response.reasoning.done' ||
        frame.type === 'response.reasoning_summary_text.done' ||
        frame.type === 'response.content_part.added' ||
        (frame.type === 'response.output_item.added' && frame.item?.type === 'message') ||
        toolEvent?.type === 'step_reasoning_done'
      ) {
        phase = '正在准备回复'
      } else if (
        choice?.delta?.reasoning_content ||
        delta?.type === 'thinking_delta' ||
        frame.type?.startsWith('response.reasoning') ||
        candidate?.content?.parts?.some((p) => p.thought)
      ) {
        phase = '正在思考'
      } else if (
        frame.type?.startsWith('response.code_interpreter_call.') ||
        frame.type?.startsWith('response.file_search_call.') ||
        frame.type?.startsWith('response.image_generation_call.') ||
        frame.type?.startsWith('response.function_call') ||
        (frame.type === 'response.output_item.added' && frame.item?.type === 'function_call')
      ) {
        phase = '工具处理中'
      } else if (frame.type === 'response.queued') {
        phase = '上游排队中'
      } else if (
        frame.type === 'response.created' ||
        frame.type === 'message_start' ||
        frame.type === 'response.in_progress'
      ) {
        phase = '已收到响应'
      }
      if (phase) {
        onProgress?.()
        task?.activity(phase)
        update('', phase === '正在思考', phase)
      } else {
        task?.touch()
      }
    }
  }
  try {
    while (!done) {
      signal?.throwIfAborted()
      const part = await reader.read()
      signal?.throwIfAborted()
      if (part.value) {
        task?.heartbeat()
      }
      total += part.value?.length ?? 0
      if (
        total > 48 * 1024 * 1024 ||
        result.content.length > 2 * 1024 * 1024 ||
        buffer.length > 2 * 1024 * 1024
      ) {
        throw new Error('本次输出过长，已停止接收。')
      }
      buffer += (part.value ?? '') + (part.done ? '\n\n' : '')
      let pos
      while ((pos = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, pos).replace(/\r$/, '')
        buffer = buffer.slice(pos + 1)
        if (!line) parse()
        else if (line.startsWith('data:')) {
          if (event.length + line.length > 3 * 1024 * 1024) {
            throw new Error('响应事件过大。')
          }
          event += `${line.slice(5).trimStart()}\n`
        }
      }
      if (part.done) {
        eof = true
        break
      }
    }
    // A terminal frame can precede the HTTP EOF. Once we already have usage,
    // finish promptly instead of burning 320ms on every agent round-trip.
    if (done && !eof && !signal?.aborted) {
      clearTimeout(tail)
      tail = setTimeout(abort, result.usage ? 35 : 140)
      for (let i = 0; i < 4; i++) {
        const next = await reader.read().catch(() => undefined)
        if (!next) break
        if (next.done) { eof = true; break }
      }
    }
  } finally {
    clearTimeout(tail)
    signal?.removeEventListener('abort', abort)
    if (!eof) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (truncated) throw new Error(`回答未完成（已接收 ${result.content.length.toLocaleString()} 字符），已保留部分内容。`)
  if (!finished && (!done || expectsTerminal)) {
    throw new Error(
      result.content.length > 0
        ? `连接在接收 ${result.content.length.toLocaleString()} 字符后提前结束，已保留收到的内容。`
        : interrupted
    )
  }
  if (!result.content.trim()) {
    throw new Error('模型没有返回文字，请检查模型选择。')
  }
  return result
}

async function errorBody(
  response: Response,
  signal: AbortSignal
): Promise<Frame | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return
  const abort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    let text = ''
    const decoder = new TextDecoder()
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return JSON.parse(text + decoder.decode()) as Frame
      if (text.length + value.length > 32768) return
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    signal.throwIfAborted()
    return
  } finally {
    signal.removeEventListener('abort', abort)
    abort()
  }
}
function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined
  const seconds = Number(header.trim())
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(8000, Math.round(seconds * 1000))
  const dateMs = Date.parse(header)
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now()
    if (delta > 0) return Math.min(8000, delta)
  }
  return undefined
}

async function sleepAbortable(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('已取消'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isRetryableResponse(response: Response, external: boolean): boolean {
  const status = response.status
  if (external) {
    return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 529
  }
  // For first-party /pg/workbench, only auto-retry when the server explicitly
  // confirms a safe pre-billing rejection (never double-submit uncertain calls).
  if (response.headers.get('X-Workbench-Retryable') === '1') {
    return status === 429 || status === 502 || status === 503 || status === 504 || status === 529
  }
  return status === 429 && response.headers.has('Retry-After')
}

async function fetchWithRetry(args: {
  attempt: (alternate: boolean, retryCount: number) => Promise<Response>
  request: Request
  model: Model
  monitor?: Monitor
  signal: AbortSignal
  guard: ReturnType<typeof deadline>
}): Promise<{ response: Response; model: Model; retries: number }> {
  const { attempt, request, monitor, signal, guard } = args
  const task = monitor?.task
  let model = args.model
  let retries = 0
  let switchedGroup = false
  const maxRetries = 2
  while (true) {
    const attemptStart = Date.now()
    let response: Response
    try {
      response = await attempt(switchedGroup, retries)
    } catch (err) {
      // Never auto-retry image generation on ambiguous network drops; only retry instant (<2.5s) pre-connect chat drops.
      const fastNetworkDrop =
        request.kind !== 'image' &&
        err instanceof TypeError &&
        !signal.aborted &&
        !guard.expired() &&
        Date.now() - attemptStart < 2500
      if (fastNetworkDrop && retries < maxRetries) {
        retries++
        const waitMs = Math.round((retries === 1 ? 1200 : 2600) + Math.random() * 350)
        task?.note(`网络连接波动，${(waitMs / 1000).toFixed(1)} 秒后自动重试（${retries}/${maxRetries}）`)
        await sleepAbortable(waitMs, guard.signal)
        continue
      }
      throw err
    }

    if (
      !model.external &&
      !switchedGroup &&
      monitor &&
      (response.status === 503 || response.status === 502) &&
      response.headers.get('X-Workbench-Fallback') === 'group'
    ) {
      const next = backupModel(request, monitor.models)
      if (next) {
        void response.body?.cancel().catch(() => {})
        guard.signal.throwIfAborted()
        model = next
        switchedGroup = true
        task?.switchTo(model)
        continue
      }
    }

    if (!response.ok && isRetryableResponse(response, !!model.external) && retries < maxRetries) {
      const waitMs =
        parseRetryAfterMs(response.headers.get('Retry-After')) ??
        Math.round((retries === 0 ? 1200 : 2800) + Math.random() * 400)
      void response.body?.cancel().catch(() => {})
      retries++
      task?.note(
        `上游暂忙（HTTP ${response.status}），${(waitMs / 1000).toFixed(1)} 秒后自动重试（${retries}/${maxRetries}）`
      )
      await sleepAbortable(waitMs, guard.signal)
      continue
    }
    return { response, model, retries }
  }
}

function isImageParamCompatError(reason: string): boolean {
  if (!reason) return false
  if (
    /images endpoint requires an image model|content_policy|safety|moderation_blocked|billing|quota|balance|invalid_api_key/i.test(
      reason
    )
  ) {
    return false
  }
  return /invalid_request_error|unknown_parameter|unrecognized|unsupported\s+(?:param|parameter|field|size|background|moderation|input_fidelity)|请检查模型.{0,6}生成参数/i.test(
    reason
  )
}

function appendSizeHint(prompt: string, size?: string): string {
  if (!size) return prompt
  const m = /^(\d+)x(\d+)$/.exec(size.trim())
  if (!m) return prompt
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return prompt
  let ratio = `${w}:${h} portrait`
  if (w === h) ratio = '1:1 square'
  else if (w > h) ratio = `${w}:${h} landscape`
  if (prompt.includes(size) || prompt.toLowerCase().includes(ratio.split(' ')[1])) return prompt
  return `${prompt.trim()}\nAspect ratio: ${ratio} (${w}x${h}).`
}

export async function generate(
  user: number,
  request: Request,
  signal: AbortSignal,
  update: StreamUpdate,
  monitor?: Monitor
): Promise<Result & { model: Model }> {
  if (
    containsCredential(request.prompt ?? '') ||
    request.messages?.some(
      (m) => m.role === 'user' && containsCredential(m.content)
    )
  ) {
    throw new Error('请移除兑换码或密钥后再发送。')
  }
  const guard = deadline(signal)
  const task = monitor?.task
  const operation = monitor?.operation ?? '对话'
  const startedAt = Date.now()
  let model = request.model
  let retries = 0
  let requestId: string | null = null
  let receivedChars = 0
  const idempotencyKey = crypto.randomUUID()
  try {
    const attempt = async (alternate: boolean, retryCount: number, compatMode = false) => {
      guard.signal.throwIfAborted()
      let start: Phase = '已发送请求'
      if (request.picture) start = '正在读图'
      else if (task?.plain) start = '读取文档'
      task?.begin(model, operation, start, alternate || retryCount > 0)
      if (model.external) {
        return direct(user, { ...request, model }, guard.signal)
      }
      // Strict allowlist matching production new-api studioRequest (DisallowUnknownFields).
      // Never spread arbitrary client-only fields (cacheKey, autoSearch, readPages) into body.
      const wireBody: Record<string, unknown> = {
        group: model.group,
        model: model.name,
        kind: request.kind,
      }
      if (request.picture) wireBody.picture = request.picture
      if (request.morePictures?.length) wireBody.morePictures = request.morePictures
      if (request.kind === 'chat') {
        if (request.messages !== undefined) wireBody.messages = request.messages
        if (request.effort) wireBody.effort = request.effort
        if (request.search) wireBody.search = true
        if (request.style) wireBody.style = request.style
      } else {
        if (request.prompt !== undefined) {
          wireBody.prompt = compatMode ? appendSizeHint(request.prompt, request.size) : request.prompt
        }
        if (request.quality) wireBody.quality = request.quality
        if (request.format) wireBody.format = request.format
        if (!compatMode) {
          if (request.size) wireBody.size = request.size
          if (request.complexity) wireBody.complexity = request.complexity
          if (request.background) wireBody.background = request.background
          if (request.moderation) wireBody.moderation = request.moderation
          if (request.inputFidelity && request.picture) wireBody.input_fidelity = request.inputFidelity
        }
      }
      const body = JSON.stringify(wireBody)
      if (new Blob([body]).size > 2 * 1024 * 1024) fail(413)
      return fetch('/pg/workbench', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          'New-Api-User': String(user),
          'Content-Type': 'application/json',
          'Accept-Language': 'zh-CN',
          'Idempotency-Key': idempotencyKey,
          ...(request.kind === 'chat' && request.cacheKey
            ? { 'X-Workbench-Cache-Key': request.cacheKey }
            : {}),
          ...(alternate
            ? { 'X-Workbench-Max-Ratio': String(request.model.multiplier) }
            : {}),
        },
        body,
        signal: guard.signal,
      })
    }

    const fetched = await fetchWithRetry({ attempt, request, model, monitor, signal, guard })
    let response = fetched.response
    model = fetched.model
    retries = fetched.retries

    guard.signal.throwIfAborted()
    requestId = model.external ? null : response.headers.get('X-Oneapi-Request-Id')
    task?.acknowledge(requestId)
    if (!response.ok) {
      const err = await errorBody(response, guard.signal)
      const reason =
        err?.error?.message ??
        (typeof err?.message === 'string' ? err.message : '')
      const hasOptionalImgParams = Boolean(
        request.size ||
          request.complexity ||
          request.background ||
          request.moderation ||
          request.inputFidelity
      )
      if (
        request.kind === 'image' &&
        !model.external &&
        response.status === 400 &&
        hasOptionalImgParams &&
        isImageParamCompatError(reason)
      ) {
        task?.note('上游未接受附加画幅参数，正以兼容参数重试')
        retries++
        const compatResponse = await attempt(false, retries, true)
        guard.signal.throwIfAborted()
        requestId = compatResponse.headers.get('X-Oneapi-Request-Id')
        task?.acknowledge(requestId)
        response = compatResponse
      }
      if (!response.ok) {
        task?.note(`请求未成功　HTTP ${response.status}`)
        const finalErr =
          response === fetched.response ? err : await errorBody(response, guard.signal)
        fail(
          response.status,
          finalErr?.error?.message ??
            (typeof finalErr?.message === 'string' ? finalErr.message : ''),
          requestId,
          retries
        )
      }
    }
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      const result = await streamText(
        response,
        (text, thinking, phase) => {
          if (text) receivedChars = text.length
          update(text, thinking, phase)
        },
        task,
        guard.signal,
        () => guard.pulse(180000)
      )
      guard.signal.throwIfAborted()
      return { ...result, model }
    }
    if (Number(response.headers.get('content-length')) > 30 * 1024 * 1024) {
      void response.body?.cancel().catch(() => {})
      throw new Error('图片过大，请选择较小的尺寸。')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new Error(interrupted)
    const abort = () => {
      void reader.cancel().catch(() => {})
    }
    guard.signal.addEventListener('abort', abort, { once: true })
    const decoder = new TextDecoder()
    let bodyText = '',
      bytes = 0
    try {
      while (true) {
        guard.signal.throwIfAborted()
        const { done, value } = await reader.read()
        guard.signal.throwIfAborted()
        if (!done) {
          task?.activity(request.kind === 'image' ? '接收图片' : '接收结果')
        }
        if (done) break
        bytes += value.byteLength
        if (bytes > 30 * 1024 * 1024) {
          throw new Error('结果过大，请选择较小的尺寸。')
        }
        bodyText += decoder.decode(value, { stream: true })
      }
    } finally {
      guard.signal.removeEventListener('abort', abort)
      void reader.cancel().catch(() => {})
    }
    const data = JSON.parse(bodyText + decoder.decode()) as Frame
    if (data.error || data.success === false) {
      fail(
        400,
        data.error?.message ??
          (typeof data.message === 'string' ? data.message : '')
      )
    }
    const usage = data.usage ? usageOf(data.usage) : undefined
    if (request.kind === 'image') {
      const item = data.data?.[0]
      const picture = safePicture(item?.b64_json || item?.url || '')
      if (!picture) {
        throw new Error('未收到可显示的图片，请在请求日志中核对结果。')
      }
      return { model, picture, content: item?.revised_prompt ?? '', usage }
    }
    const content = data.choices?.[0]?.message?.content ?? nativeText(data)
    if (!content?.trim()) throw new Error('模型没有返回文字。')
    const output: Result = { content, usage }
    collectSources(data, output)
    mergeUsage(data, output)
    task?.found(output.sources)
    return { ...output, model }
  } catch (error) {
    if (signal.aborted) throw new Error('已停止生成。')
    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
    const stageInfo = task?.phase ? `阶段：${task.phase}` : ''
    const charInfo = receivedChars > 0 ? `已接收 ${receivedChars.toLocaleString()} 字符` : '未收到正文'
    const reqInfo = requestId && /^[\w.-]{6,100}$/.test(requestId) ? `请求号 ${requestId}` : ''
    const retryInfo = retries > 0 ? `已自动重试 ${retries} 次` : ''
    const meta = [stageInfo, charInfo, `耗时 ${elapsedSec}s`, reqInfo, retryInfo].filter(Boolean).join(' · ')
    if (guard.expired()) {
      const stalled = receivedChars > 0
        ? '流式输出连续静默超时，上游可能已卡住'
        : '等待上游首字响应已达 360 秒，上游可能仍在排队或思考'
      const cause = guard.reason() === 'total' ? '单次流式生成总时长已达 600 秒上限，已停止接收' : stalled
      throw new Error(`${cause}（${meta}），请先核对请求日志与用量后再试。`)
    }
    if (error instanceof SyntaxError) {
      throw new Error(`上游返回了无法解析的数据帧（${meta}），请核对请求日志后再试。`)
    }
    if (error instanceof TypeError) {
      throw new Error(`网络连接意外中断（${meta}），请检查网络或核对请求日志后再试。`)
    }
    throw error
  } finally {
    guard.close()
  }
}
