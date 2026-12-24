import { local } from './local'
import {
  createProviderWorker,
  getActiveConnection,
  providerUnavailable,
  registerActiveConnection,
} from './provider'
import {
  defaultGroupName,
  discoverToCatalog,
  maskKey,
  type PoolCatalogItem,
  type ProbeResult,
  type ProviderConnection,
  type ProviderPreset,
  type ProviderProtocol,
} from './provider-pool'
import {
  normalizeProviderInput,
  providerBase,
  responseEndpoint,
  type DeepSeekInfo,
  type RemoteRequest,
} from './provider-request'

export function addProviderConnection(
  user: number,
  input: {
    name?: string
    preset: ProviderPreset
    baseUrl: string
    key: string
    protocol?: ProviderProtocol
  },
  signal: AbortSignal
): Promise<ProviderConnection> {
  signal.throwIfAborted()
  const base = providerBase(normalizeProviderInput(input.baseUrl))
  const secret = input.key.trim()
  if (!/^[\x21-\x7e]{6,1024}$/u.test(secret)) {
    throw new Error('请填写有效的密钥。')
  }
  const worker = createProviderWorker()
  const id = crypto.randomUUID()
  const host = new URL(base).host
  const groupName = input.name?.trim().slice(0, 48) || defaultGroupName(input.preset, base)
  const initialResponses = !!responseEndpoint(base, !!local) || input.protocol === 'responses'
  const keyMask = maskKey(secret)

  return new Promise<ProviderConnection>((resolve, reject) => {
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
        let rawList: unknown[] | null = null
        if (Array.isArray(e.data)) rawList = e.data
        else if (Array.isArray(e.data?.models)) rawList = e.data.models
        if (!rawList) return fail()
        const resolvedBase = typeof e.data?.baseUrl === 'string' ? e.data.baseUrl : base
        const responses = typeof e.data?.responses === 'boolean' ? e.data.responses : initialResponses
        const catalog = discoverToCatalog(
          resolvedBase,
          rawList as (string | DeepSeekInfo)[],
          !!local
        )
        if (!catalog.length) return fail()
        done()
        registerActiveConnection({
          id,
          name: groupName,
          worker,
          user,
          host,
          baseUrl: resolvedBase,
          responses,
        })
        resolve({
          id,
          name: groupName,
          preset: input.preset,
          baseUrl: resolvedBase,
          host,
          keyMask,
          enabled: true,
          responses,
          protocol: input.protocol ?? (responses ? 'responses' : ''),
          catalog,
        })
      },
      { signal: ctrl.signal }
    )
    worker.postMessage({ base, key: secret, desktop: !!local, protocol: input.protocol ?? '' })
  })
}

export function refreshProviderConnection(
  user: number,
  connectionId: string,
  signal: AbortSignal
): Promise<PoolCatalogItem[]> {
  const conn = getActiveConnection(user, connectionId)
  if (!conn) {
    throw new Error('该自定义分组已断开，请重新添加。')
  }
  signal.throwIfAborted()
  const { port1, port2 } = new MessageChannel()
  return new Promise<PoolCatalogItem[]>((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      signal.removeEventListener('abort', abort)
      port1.close()
    }
    const abort = () => {
      cleanup()
      if (!settled) {
        settled = true
        reject(new Error('已取消'))
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    port1.addEventListener(
      'message',
      ({ data }) => {
        cleanup()
        if (settled) return
        settled = true
        if (!data?.ok || !Array.isArray(data.models)) {
          reject(new Error('刷新模型列表失败，请核对服务商状态。'))
          return
        }
        resolve(
          discoverToCatalog(
            conn.baseUrl,
            data.models as (string | DeepSeekInfo)[],
            !!local
          )
        )
      },
      { once: true }
    )
    port1.start()
    conn.worker.postMessage({ op: 'refresh' }, [port2])
  })
}

export function probeProviderModel(
  user: number,
  connectionId: string,
  r: RemoteRequest,
  signal: AbortSignal
): Promise<ProbeResult> {
  const conn = getActiveConnection(user, connectionId)
  if (!conn) {
    return Promise.resolve({ ok: false, ms: 0, error: '连接已断开' })
  }
  if (signal.aborted) {
    return Promise.resolve({ ok: false, ms: 0, error: '已取消' })
  }
  const { port1, port2 } = new MessageChannel()
  return new Promise<ProbeResult>((resolve) => {
    let settled = false
    const finish = (res: ProbeResult) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      port1.close()
      resolve(res)
    }
    const abort = () => {
      try {
        port1.postMessage('abort')
      } catch {}
      finish({ ok: false, ms: 0, error: '已取消' })
    }
    signal.addEventListener('abort', abort, { once: true })
    port1.addEventListener(
      'message',
      ({ data }) => {
        if (!data || typeof data.ok !== 'boolean') {
          finish({ ok: false, ms: 0, error: '测试无响应' })
          return
        }
        finish(data as ProbeResult)
      },
      { once: true }
    )
    port1.start()
    conn.worker.postMessage({ op: 'probe', request: r }, [port2])
  })
}
