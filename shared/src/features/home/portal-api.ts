import type { SystemStatus } from '../auth/types'

export class PortalError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number
  ) {
    super(message)
  }
}
type RequestOptions = { body?: unknown; user?: number; method?: string }
export async function portalEnvelope<T>(
  path: string,
  signal: AbortSignal,
  options: RequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': 'zh-CN',
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (path === '/api/user/logout' || path === '/api/user/reset') {
    headers['Idempotency-Key'] = crypto.randomUUID()
  }
  if (options.user) headers['New-Api-User'] = String(options.user)
  const res = await fetch(path, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    mode: 'same-origin',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  })
  const result = await res.json().catch(() => null)
  if (!res.ok || !result?.success) {
    throw new PortalError(
      result?.message ||
        (res.status === 429
          ? '操作太频繁，请稍后再试。'
          : '服务暂时不可用，请重试。'),
      result?.code,
      res.status
    )
  }
  return result as T
}
export async function portalRequest<T>(
  path: string,
  signal: AbortSignal,
  options: RequestOptions = {}
): Promise<T> {
  return (await portalEnvelope<{ data: T }>(path, signal, options)).data
}
export function errorText(error: unknown, fallback = '连接中断，请稍后重试。') {
  return error instanceof PortalError ? error.message : fallback
}
export function panelButton(
  label: string,
  handler: () => void,
  className = 'panel-link'
) {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = className
  b.textContent = label
  b.addEventListener('click', handler)
  return b
}

// Only start these reads on navigation. A form must never be usable before its policy arrives.
export function loadSignIn(signal: AbortSignal) {
  return Promise.all([
    import('./portal-auth'),
    portalRequest<NonNullable<SystemStatus['data']>>('/api/status', signal),
  ])
}
