import { local } from './local'
import {
  normalizeProviderInput,
  providerBase,
  remoteModels,
  responseEndpoint,
  type DeepSeekInfo,
  type Provider,
  type RemoteRequest,
} from './provider-request'

export {
  chatBody,
  providerBase,
  remoteModels,
  type Provider,
  type RemoteRequest,
} from './provider-request'
export type {
  PoolCatalogItem,
  PoolEntry,
  PoolModelKind,
  ProbeResult,
  ProviderConnection,
  ProviderPoolState,
  ProviderPreset,
  ProviderProtocol,
} from './provider-pool'

export type ActiveConnection = {
  id: string
  name: string
  worker: Worker
  user: number
  host: string
  baseUrl: string
  responses: boolean
}

const activeConnections = new Map<string, ActiveConnection>()
export const providerUnavailable = '无法直连，请核对地址、密钥以及服务商的 CORS 设置。'

export function registerActiveConnection(conn: ActiveConnection) {
  activeConnections.set(conn.id, conn)
}

export function getActiveConnection(user: number, connectionId: string) {
  const conn = activeConnections.get(connectionId)
  return conn && conn.user === user ? conn : undefined
}

function resolveConnection(user: number, model: RemoteRequest['model']) {
  if (model.providerId) {
    const exact = activeConnections.get(model.providerId)
    return exact && exact.user === user ? exact : undefined
  }
  for (const conn of activeConnections.values()) {
    if (conn.user !== user) continue
    if (model.group === conn.name || model.group === `自定义 ${conn.host}`) {
      return conn
    }
  }
  return undefined
}

export function disconnect(connectionId?: string) {
  if (connectionId) {
    const target = activeConnections.get(connectionId)
    if (target) {
      target.worker.terminate()
      activeConnections.delete(connectionId)
    }
    return
  }
  for (const conn of activeConnections.values()) {
    conn.worker.terminate()
  }
  activeConnections.clear()
}

export function renameActiveConnection(connectionId: string, name: string) {
  const conn = activeConnections.get(connectionId)
  if (conn) conn.name = name
}

export function allowProviderModel(connectionId: string, modelId: string) {
  const conn = activeConnections.get(connectionId)
  if (conn) conn.worker.postMessage({ allow: modelId })
}

// Each task stays on the worker or first-party Responses endpoint selected at
// launch, even across reconnects to another URL or account on the same host.
export function responseSession(user: number, model: RemoteRequest['model']) {
  if (!model.external) {
    if (model.capabilities?.agentProtocol !== 'responses') return
    return (
      agent: NonNullable<RemoteRequest['agent']>,
      effort: string | undefined,
      signal: AbortSignal,
      cacheKey?: string,
      idempotencyKey?: string
    ) => {
      const reasoning = effort
        ? {
            effort,
            ...(agent.reasoningSummary && effort !== 'none'
              ? { summary: agent.reasoningSummary }
              : {}),
          }
        : undefined
      const body: Record<string, unknown> = {
        group: model.group,
        model: model.name,
        instructions: agent.instructions,
        input: agent.input,
        tools: agent.tools,
        tool_choice: 'auto',
        parallel_tool_calls: agent.parallelToolCalls ?? true,
        include: agent.include ?? ['reasoning.encrypted_content'],
        stream: true,
        store: false,
        ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
        ...(reasoning ? { reasoning } : {}),
      }
      return fetch('/pg/workbench/responses', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          'New-Api-User': String(user),
          'Content-Type': 'application/json',
          'Accept-Language': 'zh-CN',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
          ...(cacheKey ? { 'X-Workbench-Cache-Key': cacheKey } : {}),
        },
        body: JSON.stringify(body),
        signal,
      })
    }
  }
  if (model.protocol === 'chat') return
  const provider = resolveConnection(user, model)
  if (!provider) return
  if (!provider.responses && model.protocol !== 'responses') return
  return (
    agent: NonNullable<RemoteRequest['agent']>,
    effort: string | undefined,
    signal: AbortSignal,
    cacheKey?: string,
    _idempotencyKey?: string
  ) => {
    if (activeConnections.get(provider.id) !== provider)
      {throw new Error('自定义模型连接已更换，请重新开始任务。')}
    return direct(user, { kind: 'chat', model, agent, effort, cacheKey }, signal)
  }
}

export function chatToolsSession(user: number, model: RemoteRequest['model']) {
  if (!model.external) {
    if (model.capabilities?.agentProtocol !== 'chat-tools') return
    return (
      chatAgent: NonNullable<RemoteRequest['chatAgent']>,
      effort: string | undefined,
      signal: AbortSignal,
      cacheKey?: string,
      idempotencyKey?: string
    ) => {
      const body: Record<string, unknown> = {
        group: model.group,
        model: model.name,
        messages: chatAgent.messages,
        tools: chatAgent.tools,
        tool_choice: 'auto',
        parallel_tool_calls: chatAgent.parallelToolCalls ?? true,
        stream: true,
        store: false,
        ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
        ...(effort ? { reasoning_effort: effort } : {}),
      }
      if (/^deepseek-(?:flash|v4-)/iu.test(model.name) && effort) {
        body.thinking = { type: effort === 'none' ? 'disabled' : 'enabled' }
        if (effort === 'none') delete body.reasoning_effort
      }
      return fetch('/pg/workbench/chat-tools', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: {
          'New-Api-User': String(user),
          'Content-Type': 'application/json',
          'Accept-Language': 'zh-CN',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
          ...(cacheKey ? { 'X-Workbench-Cache-Key': cacheKey } : {}),
        },
        body: JSON.stringify(body),
        signal,
      })
    }
  }
  const provider = resolveConnection(user, model)
  if (!provider) return
  if (provider.responses || model.protocol === 'responses') return
  if (provider.host === 'generativelanguage.googleapis.com' || provider.host === 'api.anthropic.com') return
  return (
    chatAgent: NonNullable<RemoteRequest['chatAgent']>,
    effort: string | undefined,
    signal: AbortSignal,
    cacheKey?: string,
    _idempotencyKey?: string
  ) => {
    if (activeConnections.get(provider.id) !== provider)
      {throw new Error('自定义模型连接已更换，请重新开始任务。')}
    return direct(user, { kind: 'chat', model, chatAgent, effort, cacheKey }, signal)
  }
}

export function direct(user: number, r: RemoteRequest, signal: AbortSignal) {
  const provider = resolveConnection(user, r.model)
  if (!provider) {
    throw new Error('请重新连接自定义模型。')
  }
  signal.throwIfAborted()
  const { port1, port2 } = new MessageChannel()
  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let closed = false
    const closePort = (reason?: 'done' | 'abort') => {
      if (closed) return
      closed = true
      signal.removeEventListener('abort', abort)
      if (reason) {
        try {
          port1.postMessage(reason)
        } catch {}
      }
      port1.close()
    }
    const abort = () => {
      closePort('abort')
      if (!settled) {
        settled = true
        reject(new Error('已取消'))
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    port1.addEventListener(
      'message',
      ({ data }) => {
        if (!data?.stream) {
          closePort()
          if (!settled) {
            settled = true
            reject(
              Object.assign(
                new Error(
                  data?.status
                    ? `自定义服务响应异常（${data.status}）`
                    : providerUnavailable
                ),
                { status: data?.status }
              )
            )
          }
          return
        }
        const reader = (data.stream as ReadableStream<Uint8Array>).getReader()
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read()
              if (done) {
                closePort('done')
                controller.close()
              } else {
                controller.enqueue(value)
              }
            } catch (err) {
              closePort('abort')
              controller.error(err)
            }
          },
          cancel(reason) {
            closePort('abort')
            return reader.cancel(reason)
          },
        })
        if (!settled) {
          settled = true
          resolve(new Response(body, { headers: { 'Content-Type': data.mime } }))
        } else {
          void body.cancel().catch(() => {})
        }
      },
      { once: true }
    )
    port1.start()
    provider.worker.postMessage({ request: r }, [port2])
  })
}

export function createProviderWorker() {
  return new Worker(new URL('./provider.worker.ts', import.meta.url), {
    type: 'module',
  })
}

export function connectProvider(
  user: number,
  input: string,
  key: string,
  signal: AbortSignal
): Promise<Provider> {
  signal.throwIfAborted()
  const base = providerBase(normalizeProviderInput(input))
  const secret = key.trim()
  if (!/^[\x21-\x7e]{6,1024}$/u.test(secret)) {
    throw new Error('请填写有效的密钥。')
  }
  const worker = createProviderWorker()
  const id = crypto.randomUUID()
  const host = new URL(base).host
  return new Promise<Provider>((resolve, reject) => {
    const ctrl = new AbortController()
    const done = () => ctrl.abort()
    const fail = () => {
      worker.terminate()
      done()
      reject(new Error(providerUnavailable))
    }
    const timer = AbortSignal.any([signal, AbortSignal.timeout(18000)])
    timer.addEventListener('abort', fail, { signal: ctrl.signal })
    worker.addEventListener('error', fail, { signal: ctrl.signal })
    worker.addEventListener(
      'message',
      (e) => {
        let rawList: (string | DeepSeekInfo)[] | null = null
        if (Array.isArray(e.data)) rawList = e.data
        else if (Array.isArray(e.data?.models)) rawList = e.data.models
        if (!rawList) return fail()
        const resolvedBase = typeof e.data?.baseUrl === 'string' ? e.data.baseUrl : base
        const models = remoteModels(resolvedBase, rawList, !!local)
        if (!models.chat.length && !models.image.length) return fail()
        done()
        const responses = typeof e.data?.responses === 'boolean' ? e.data.responses : !!responseEndpoint(resolvedBase, !!local)
        registerActiveConnection({ id, name: `自定义 ${host}`, worker, user, host, baseUrl: resolvedBase, responses })
        resolve({ ...models, id })
      },
      { signal: ctrl.signal }
    )
    worker.postMessage({ base, key: secret, desktop: !!local })
  })
}
