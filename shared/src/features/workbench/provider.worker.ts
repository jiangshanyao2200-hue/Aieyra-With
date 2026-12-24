import { deepseekWeb, deepseekHits } from './provider-web'
import {
  deepseekInfo,
  googleCatalog,
  googleImage,
  googlePicture,
  providerChat,
  providerBase,
  responseEndpoint,
  type DeepSeekInfo,
  type RemoteRequest,
} from './provider-request'

async function readProviderBlob(r: Response, max: number) {
  if (!r.ok || !r.body || Number(r.headers.get('content-length')) > max) throw new Error()
  const reader = r.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.length) > max) throw new Error()
      chunks.push(new Uint8Array(value))
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
  return new Blob(chunks)
}

// One user-chosen endpoint per worker. No cookies or fallback to the site relay.
let base = '',
  key = ''
let desktop = false
let responses = false
const known = new Set<string>()
const validModelId = /^[a-z\d_.:/@+-]{1,160}$/iu

// Stop a misconfigured endpoint from echoing this connection's key into a
// tool, a preview or the chat history. Keep any unfinished prefix in the worker.
function guardStream(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true }),
    encoder = new TextEncoder()
  let pending = ''
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const text = pending + decoder.decode(chunk, { stream: true })
        if (text.includes(key)) throw new Error('服务返回了连接密钥，已停止接收。')
        let n = Math.min(key.length - 1, text.length)
        while (n > 0 && !text.endsWith(key.slice(0, n))) n--
        if (text.length > n)
          {controller.enqueue(encoder.encode(text.slice(0, text.length - n)))}
        pending = text.slice(text.length - n)
      },
      flush(controller) {
        const end = pending + decoder.decode()
        if (end) controller.enqueue(encoder.encode(end))
      },
    })
  )
}

async function call(
  path: string,
  body?: FormData | string,
  signal?: AbortSignal
) {
  const host = new URL(base).host
  const headers = new Headers()
  if (desktop && !responses && host === 'generativelanguage.googleapis.com') {
    headers.set('x-goog-api-key', key)
    if (path.startsWith('/interactions')) headers.set('Api-Revision', '2026-05-20')
  } else if (desktop && !responses && host === 'api.anthropic.com') {
    headers.set('x-api-key', key)
    headers.set('anthropic-version', '2023-06-01')
    headers.set('anthropic-dangerous-direct-browser-access', 'true')
  } else headers.set('Authorization', `Bearer ${  key}`)
  if (typeof body === 'string') headers.set('Content-Type', 'application/json')
  return fetch(base + path, {
    method: body ? 'POST' : 'GET',
    body,
    headers,
    signal,
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    mode: 'cors',
  })
}

async function fetchModelsFrom(root: string, signal: AbortSignal): Promise<(string | DeepSeekInfo)[]> {
  const google =
    desktop && !responses && new URL(root).host === 'generativelanguage.googleapis.com'
  const seen = new Set<string>()
  const details = new Map<string, ReturnType<typeof deepseekInfo>>()
  const discovered = new Set<string>()
  let token = ''
  const prevBase = base
  base = root
  try {
    do {
      const path =
        `/models${
          google
            ? '?pageSize=100' + (token ? '&pageToken=' + encodeURIComponent(token) : '')
            : ''
        }`
      const response = await call(path, undefined, signal)
      const data = JSON.parse(
        await (await readProviderBlob(response, 2_000_000)).text()
      )
      const page = google ? googleCatalog(data) : undefined
      const ids = page ? page.ids : data.data?.map((m: { id?: string }) => m?.id)
      if (
        desktop &&
        new URL(root).host === 'api.deepseek.com' &&
        Array.isArray(data.data)
      ) {
        for (const row of data.data.slice(0, 300)) {
          if (typeof row?.id === 'string' && row.id.startsWith('deepseek-')) {
            details.set(row.id, deepseekInfo(row))
          }
        }
      }
      if (!Array.isArray(ids)) throw new Error()
      for (const name of ids) {
        if (
          typeof name === 'string' &&
          validModelId.test(name) &&
          !name.includes(key)
        ) {
          discovered.add(name)
        }
        if (discovered.size >= 300) break
      }
      token = page?.token ?? ''
      if (!token || seen.has(token) || token.includes(key)) break
      seen.add(token)
    } while (discovered.size < 300 && seen.size < 6)
    if (!discovered.size) throw new Error()
    for (const name of discovered) known.add(name)
    return [...discovered].map((name) => details.get(name) ?? name)
  } catch (err) {
    base = prevBase
    throw err
  }
}

// Auto-adapt /v1 for New API, sub2api and standard OpenAI-compatible relays:
// users can enter either "https://relay.example.com" or "https://relay.example.com/v1".
function candidateModelBases(current: string): string[] {
  const u = new URL(current)
  const pathname = u.pathname.replace(/\/+$/u, '')
  if (
    u.host === 'generativelanguage.googleapis.com' ||
    u.host === 'api.openai.com' ||
    u.host === 'api.anthropic.com'
  ) {
    return [current]
  }
  const hasVersionSegment = /\/v\d+(?:beta\d*)?$/iu.test(pathname)
  if (u.host === 'api.deepseek.com') {
    return hasVersionSegment ? [current] : [current, `${current}/v1`]
  }
  if (hasVersionSegment) return [current]
  // Standard New API / sub2api / OpenAI relays expose /v1/models first, then /models.
  return [`${current}/v1`, current]
}

async function fetchModels(): Promise<(string | DeepSeekInfo)[]> {
  const signal = AbortSignal.timeout(16000)
  const candidates = candidateModelBases(base)
  let lastErr: unknown
  for (const root of candidates) {
    try {
      return await fetchModelsFrom(root, signal)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr ?? new Error()
}

function extractProbeReply(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const pieces: string[] = []
  const parseObj = (obj: Record<string, unknown>) => {
    const choices = obj.choices as
      | { delta?: { content?: string }; message?: { content?: string } }[]
      | undefined
    const choiceText = choices?.[0]?.delta?.content ?? choices?.[0]?.message?.content
    if (typeof choiceText === 'string') pieces.push(choiceText)
    if (obj.type === 'response.output_text.delta' && typeof obj.delta === 'string') {
      pieces.push(obj.delta)
    }
    const deltaObj = typeof obj.delta === 'object' ? (obj.delta as { text?: string } | null) : null
    if (typeof deltaObj?.text === 'string') pieces.push(deltaObj.text)
    const candidates = obj.candidates as { content?: { parts?: { text?: string; thought?: boolean }[] } }[] | undefined
    const parts = candidates?.[0]?.content?.parts
    if (Array.isArray(parts)) {
      for (const p of parts) if (!p.thought && typeof p.text === 'string') pieces.push(p.text)
    }
    const out = (obj.output ?? (obj.response as { output?: unknown[] } | undefined)?.output) as
      | { content?: { text?: string }[] }[]
      | undefined
    if (!pieces.length && Array.isArray(out)) {
      for (const item of out) {
        if (Array.isArray(item.content)) {
          for (const part of item.content) if (typeof part.text === 'string') pieces.push(part.text)
        }
      }
    }
  }
  if (trimmed.startsWith('{')) {
    try {
      parseObj(JSON.parse(trimmed) as Record<string, unknown>)
    } catch {}
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try {
        parseObj(JSON.parse(payload) as Record<string, unknown>)
      } catch {}
    }
  }
  return pieces.join('').replaceAll(/\s+/g, ' ').trim().slice(0, 80)
}

async function probeModel(r: RemoteRequest, port: MessagePort) {
  const started = Date.now()
  if (r.kind === 'image') {
    port.postMessage({
      ok: true,
      skipped: true,
      ms: 0,
      reply: '生图模型（已就绪，跳过生图扣费）',
    })
    port.close()
    return
  }
  if (!known.has(r.model.name)) {
    port.postMessage({ ok: false, ms: 0, error: '模型不在当前连接列表中' })
    port.close()
    return
  }
  const halt = new AbortController()
  port.addEventListener(
    'message',
    () => {
      halt.abort()
      port.close()
    },
    { once: true }
  )
  port.start()
  const signal = AbortSignal.any([halt.signal, AbortSignal.timeout(20000)])
  try {
    const chat = providerChat(
      desktop ? base : 'https://compat.invalid',
      {
        ...r,
        kind: 'chat',
        messages: [{ role: 'user', content: 'Reply with OK.' }],
      },
      responses
    )
    const body = { ...(chat.body as Record<string, unknown>) }
    if (chat.path === '/chat/completions') body.max_tokens = 24
    else if (chat.path === '/responses') body.max_output_tokens = 24
    else if (chat.path === '/messages') body.max_tokens = 24
    const response = await call(chat.path, JSON.stringify(body), signal)
    if (!response.ok || !response.body) {
      port.postMessage({
        ok: false,
        ms: Date.now() - started,
        error: `HTTP ${response.status}`,
      })
      port.close()
      return
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    try {
      while (text.length < 16384) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
        if (text.includes(key)) {
          port.postMessage({ ok: false, ms: Date.now() - started, error: '响应疑似回显密钥' })
          return
        }
        const reply = extractProbeReply(text)
        if (reply.length >= 2) {
          port.postMessage({ ok: true, ms: Date.now() - started, reply })
          return
        }
      }
      text += decoder.decode()
      if (text.includes(key)) {
        port.postMessage({ ok: false, ms: Date.now() - started, error: '响应疑似回显密钥' })
        return
      }
      const reply = extractProbeReply(text)
      port.postMessage({
        ok: true,
        ms: Date.now() - started,
        reply: reply || '已连通',
      })
    } finally {
      void reader.cancel().catch(() => {})
      port.close()
    }
  } catch (err) {
    const failure = err instanceof Error ? err.message.slice(0, 80) : '连接失败'
    port.postMessage({
      ok: false,
      ms: Date.now() - started,
      error: signal.aborted ? '已取消或超时' : failure,
    })
    port.close()
  }
}

async function invoke(r: RemoteRequest, port: MessagePort) {
  if (!known.has(r.model.name)) throw new Error()
  const halt = new AbortController()
  port.addEventListener(
    'message',
    () => {
      halt.abort()
      port.close()
    },
    { once: true }
  )
  port.start()
  const signal = AbortSignal.any([halt.signal, AbortSignal.timeout(360000)])
  let response: Response
  if (r.webTool) {
    if (!desktop || r.kind !== 'chat' || !r.model.name.startsWith('deepseek-'))
      {throw new Error()}
    const op = deepseekWeb(base, r.webTool)
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    response = await call(op.path, JSON.stringify(op.body), timeout)
    if (response.ok) {
      const data = JSON.parse(
        await (await readProviderBlob(response, 3 * 1024 * 1024)).text()
      )
      response = Response.json(deepseekHits(r.webTool, data))
    }
  } else if (
    desktop &&
    r.kind === 'image' &&
    googleImage(new URL(base).host, r.model.name)
  ) {
    response = await call('/interactions', JSON.stringify(googlePicture(r)), signal)
    if (response.ok) {
      const data = JSON.parse(
        await (await readProviderBlob(response, 30 * 1024 * 1024)).text()
      )
      const parts = Array.isArray(data.steps)
        ? data.steps
            .filter((v: { type: string }) => v.type === 'model_output')
            .flatMap((v: { content: unknown[] }) => v.content)
        : []
      const image =
        data.output_image ??
        parts.find((p: { type?: string }) => p?.type === 'image')
      if (!image?.data) throw new Error()
      response = Response.json({ data: [{ b64_json: image.data }] })
    }
  } else if (r.kind === 'image') {
    const opts: Record<string, string | undefined> = {
      model: r.model.name,
      prompt: r.prompt,
      size: r.size || undefined,
      quality: r.quality,
      output_format: r.format,
      complexity: r.complexity,
      background: r.background,
      moderation: r.moderation,
      input_fidelity: r.picture ? r.inputFidelity : undefined,
    }
    if (r.picture) {
      const data = new FormData()
      for (const [k, v] of Object.entries(opts)) if (v) data.append(k, v)
      for (const img of [r.picture, ...(r.morePictures ?? [])]) {
        const mime = img.slice(5, img.indexOf(';'))
        const bytes = Uint8Array.from(atob(img.split(',')[1]), (c) =>
          c.charCodeAt(0)
        )
        data.append(
          r.morePictures?.length ? 'image[]' : 'image',
          new Blob([bytes], { type: mime }),
          `image.${mime.split('/')[1]}`
        )
      }
      response = await call('/images/edits', data, signal)
    } else {
      response = await call(
        '/images/generations',
        JSON.stringify({ ...opts, n: 1 }),
        signal
      )
    }
  } else {
    const chat = providerChat(
      desktop ? base : 'https://compat.invalid',
      r,
      responses
    )
    response = await call(chat.path, JSON.stringify(chat.body), signal)
  }
  if (!response.ok || !response.body) {
    port.postMessage({ status: response.status })
    halt.abort()
    port.close()
    return
  }
  const stream = r.agent || r.chatAgent ? guardStream(response.body) : response.body
  port.postMessage(
    {
      stream,
      mime: response.headers.get('content-type') ?? 'application/json',
    },
    [stream]
  )
}

self.addEventListener('message', (event: MessageEvent) => {
  const port = event.ports[0]
  if (!port && !base) {
    try {
      base = providerBase(event.data.base)
      desktop = event.data.desktop === true
      const explicitProto = event.data.protocol
      if (desktop) {
        const host = new URL(base).host
        const endpoint = responseEndpoint(base, desktop)
        if (endpoint) {
          base = endpoint
          responses = true
        } else if (explicitProto === 'responses') {
          responses = true
        } else if (host === 'generativelanguage.googleapis.com' && explicitProto !== 'chat') {
          base = 'https://generativelanguage.googleapis.com/v1beta'
        } else if (host === 'api.anthropic.com' && explicitProto !== 'chat') {
          base = `https://${host}/v1`
        }
      }
      key = event.data.key
      void fetchModels()
        .then((list) => self.postMessage({ models: list, baseUrl: base, responses }))
        .catch(() => self.postMessage(null))
    } catch {
      self.postMessage(null)
    }
  } else if (!port && event.data?.allow && typeof event.data.allow === 'string') {
    const id = event.data.allow.trim()
    if (validModelId.test(id) && !id.includes(key)) known.add(id)
  } else if (port && event.data?.op === 'refresh') {
    void fetchModels()
      .then((list) => {
        port.postMessage({ ok: true, models: list })
        port.close()
      })
      .catch(() => {
        port.postMessage({ ok: false })
        port.close()
      })
  } else if (port && event.data?.op === 'probe') {
    void probeModel(event.data.request, port)
  } else if (port && event.data?.request) {
    void invoke(event.data.request, port).catch(() => {
      port.postMessage(null)
      port.close()
    })
  }
})
