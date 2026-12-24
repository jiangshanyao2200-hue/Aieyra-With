import { getHostBridge } from '../bridge'
import { containsCredential } from '../intents'
import type { Progress } from '../progress'
import { direct } from '../provider'
import { pageUrl, type WebHit, type WebRequest } from '../provider-web'
import type { Model } from '../session'
import { lookup, publicQuery } from './agent-tools'

export function deepseekTools(model: Model) {
  return (
    model.external === true &&
    (model.providerHost === 'api.deepseek.com' || model.group === '自定义 api.deepseek.com') &&
    model.name.startsWith('deepseek-')
  )
}

export function canReadPages(model: Model) {
  return (
    deepseekTools(model) ||
    (model.external && model.capabilities?.search === 'google') ||
    !!getHostBridge()?.readPublicPage
  )
}

export function unsupportedTool(error: unknown) {
  return [400, 404, 405, 415, 422, 501].includes((error as { status?: number })?.status ?? 0)
}

export async function webTool(
  user: number,
  model: Model,
  op: WebRequest,
  task: Progress,
  signal: AbortSignal
): Promise<WebHit[]> {
  signal.throwIfAborted()
  if (op.kind === 'search') op = { kind: 'search', query: publicQuery(op.query) }
  else {
    const url = pageUrl(op.url)
    if (!url) throw new Error('只可阅读公开的 HTTPS 链接。')
    op = { kind: 'fetch', url }
  }
  task.note(op.kind === 'search' ? '正在搜索' : '正在读取网页')
  if (op.kind === 'search') task.query(op.query)
  if (deepseekTools(model)) {
    try {
      const response = await direct(user, { kind: 'chat', model, webTool: op }, signal)
      const hits: WebHit[] = await response.json()
      signal.throwIfAborted()
      if (hits.length) {
        task.found(hits.map((h) => h.url))
        task.note('整理来源')
        return hits
      }
    } catch (e) {
      signal.throwIfAborted()
      if (!unsupportedTool(e)) throw e
    }
  }
  if (op.kind === 'search') return lookup(op.query, task, signal)
  const bridge = getHostBridge()
  if (!bridge?.readPublicPage) throw new Error('当前设备无法读取公开网页。')
  const id = crypto.randomUUID()
  const abort = () => {
    void bridge.cancelSearch?.(id).catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const snippet = await bridge.readPublicPage(op.url, id)
    signal.throwIfAborted()
    if (!snippet || containsCredential(snippet)) throw new Error('没有取得可用的公开页面正文。')
    task.found([op.url])
    task.note('整理来源')
    return [{ url: op.url, snippet }]
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
