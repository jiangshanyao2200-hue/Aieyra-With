import {
  googleImage,
  nativeSearch,
  remoteModels,
  type DeepSeekInfo,
  type Provider,
} from './provider-request'
import type { Capabilities, Model } from './session'

export type ProviderPreset = 'deepseek' | 'relay'
export type ProviderProtocol = '' | 'chat' | 'responses'
export type PoolModelKind = 'chat' | 'image'

export type PoolCatalogItem = {
  id: string
  kind: PoolModelKind
  vision: boolean
  efforts: string[]
  defaultEffort: string
  contextWindow: number
  search?: Capabilities['search']
  sizes?: string[]
  edit?: boolean
  description?: string
}

export type ProviderConnection = {
  id: string
  name: string
  preset: ProviderPreset
  baseUrl: string
  host: string
  keyMask: string
  enabled: boolean
  responses: boolean
  protocol: ProviderProtocol
  catalog: PoolCatalogItem[]
}

export type PoolEntry = {
  id: string
  connectionId: string
  modelId: string
  kind: PoolModelKind
  enabled: boolean
  vision: boolean
  efforts: string[]
  defaultEffort: string
  contextWindow: number
  protocol: ProviderProtocol
  search?: Capabilities['search']
  sizes?: string[]
  edit?: boolean
  testedAt?: number
  testOk?: boolean
  testMs?: number
  testNote?: string
}

export type ProviderPoolState = {
  connections: ProviderConnection[]
  entries: PoolEntry[]
}

export type ProbeResult = {
  ok: boolean
  ms: number
  reply?: string
  error?: string
  skipped?: boolean
}

export const ALL_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const CONTEXT_PRESETS = [32768, 65536, 131072, 262144, 524288, 1048576] as const
const DEFAULT_IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536']

export const emptyPoolState = (): ProviderPoolState => ({ connections: [], entries: [] })

export function maskKey(key: string): string {
  const clean = key.trim()
  if (clean.length < 10) return '••••'
  return `••••${  clean.slice(-4)}`
}

export function defaultGroupName(preset: ProviderPreset, baseUrl: string): string {
  if (preset === 'deepseek') return 'DeepSeek'
  try {
    const host = new URL(baseUrl).host
    if (host === 'api.deepseek.com') return 'DeepSeek'
    if (host === 'api.openai.com') return 'OpenAI 中转'
    if (host === 'generativelanguage.googleapis.com') return 'Gemini 中转'
    if (host === 'api.anthropic.com') return 'Claude 中转'
    return host
  } catch {
    return '自定义中转站'
  }
}

export function inferContextWindow(modelId: string): number {
  const id = modelId.toLowerCase()
  if (/^gemini-(?:2|3|4)/.test(id)) return 1048576
  if (/^gpt-(?:5|6)/.test(id)) return 400000
  if (id.startsWith('gpt-4.1')) return 1048576
  if (id.startsWith('claude-')) return 200000
  if (id.startsWith('deepseek-')) return 131072
  if (/^qwen3|^glm-|^kimi-/.test(id)) return 262144
  return 131072
}

export function inferEfforts(modelId: string, discovered?: string[]): string[] {
  if (discovered?.length) return [...new Set(discovered)]
  const id = modelId.toLowerCase()
  if (/^deepseek-(?:flash|v4-|r1|reasoner)/i.test(id)) return ['none', 'low', 'high', 'max']
  if (/^gpt-(?:5|6)|^o[134](?:-|$)/i.test(id)) return ['low', 'medium', 'high', 'xhigh']
  if (/^gemini-4-(?:hydrogen|neon)/i.test(id)) return ['low', 'medium', 'high', 'xhigh']
  if (/^gemini-(?:4-carbon|3\.8-flash|3\.1-pro|3-pro|2\.5-pro)/i.test(id)) return ['low', 'medium', 'high']
  if (/^gemini-3(?:\.[156])?-flash/i.test(id)) return ['minimal', 'low', 'medium', 'high']
  if (/^claude-(?:sonnet-4|opus-4|3-7|3\.7)/i.test(id)) return ['low', 'medium', 'high', 'max']
  return []
}

export function looksLikeImageModel(modelId: string, host: string): boolean {
  if (googleImage(host, modelId)) return true
  return /(?:^gpt-image-|^dall-e-|^flux(?:-|$)|^midjourney|^mj-|^kolors|^seedream|^ideogram|^recraft|^imagen-|^stable-diffusion|^sdxl|-image(?:-preview|-pro|-flash)?$)/iu.test(
    modelId
  )
}

function isUnsupportedVideoOnlyModel(modelId: string): boolean {
  return /^(?:sora-|veo-|kling-|wan(?:x)?[.-]|seedance-|doubao-seedance|gemini-omni-|runway-|luma-|hailuo-|vidu-)/iu.test(
    modelId
  )
}

export function formatContextTokens(tokens?: number): string {
  if (!tokens || tokens <= 0) return '128K'
  if (tokens >= 1048576 && tokens % 1048576 === 0) return `${tokens / 1048576}M`
  if (tokens >= 1000000) return `${Number((tokens / 1000000).toFixed(1))}M`
  return `${Math.round(tokens / 1024)}K`
}

export function parseContextInput(raw: string): number | undefined {
  const text = raw.trim().toUpperCase().replaceAll(/[,，\s]/g, '')
  const match = /^(\d+(?:\.\d+)?)([KM])?$/.exec(text)
  if (!match) return undefined
  const num = Number(match[1])
  if (!Number.isFinite(num) || num <= 0) return undefined
  const unit = match[2]
  const value = Math.round(num * ({ M: 1048576, K: 1024 }[unit] ?? 1))
  if (value < 4096 || value > 2097152) return undefined
  return value
}

export function discoverToCatalog(
  baseUrl: string,
  rawIds: (string | DeepSeekInfo)[],
  desktop: boolean
): PoolCatalogItem[] {
  const host = new URL(baseUrl).host
  const legacy = remoteModels(baseUrl, rawIds, desktop)
  const byId = new Map<string, Model>()
  for (const m of [...legacy.chat, ...legacy.image]) byId.set(m.name, m)
  const items: PoolCatalogItem[] = []
  const seen = new Set<string>()
  for (const entry of rawIds) {
    const id = typeof entry === 'string' ? entry : entry.id
    if (!id || seen.has(id)) continue
    if (/(?:embedding|moderation|whisper|tts|rerank|audio|realtime)/iu.test(id) || isUnsupportedVideoOnlyModel(id)) continue
    seen.add(id)
    const info = typeof entry === 'string' ? undefined : entry
    const baseModel = byId.get(id)
    const isImage = looksLikeImageModel(id, host)
    const kind: PoolModelKind = isImage ? 'image' : 'chat'
    const efforts = inferEfforts(id, info?.efforts ?? baseModel?.capabilities?.efforts)
    const vision =
      info?.vision ??
      baseModel?.capabilities?.vision ??
      /^(?:deepseek-(?:flash|v4-flash(?:-vision-exp)?)$|gpt-(?:4o|4\.1|5|6)|gemini-|claude-)|vision|vl\b/iu.test(id)
    items.push({
      id,
      kind,
      vision: kind === 'chat' ? vision : false,
      efforts: kind === 'chat' ? efforts : [],
      defaultEffort: '',
      contextWindow: inferContextWindow(id),
      search: desktop ? nativeSearch(host, id) : undefined,
      sizes: baseModel?.capabilities?.sizes ?? (isImage && !googleImage(host, id) ? DEFAULT_IMAGE_SIZES : undefined),
      edit: isImage ? true : undefined,
      description: baseModel?.description,
    })
  }
  return items
}

export function createManualCatalogItem(baseUrl: string, modelId: string, desktop: boolean): PoolCatalogItem {
  const cleanId = modelId.trim()
  const host = new URL(baseUrl).host
  const isImage = looksLikeImageModel(cleanId, host)
  const kind: PoolModelKind = isImage ? 'image' : 'chat'
  return {
    id: cleanId,
    kind,
    vision: kind === 'chat',
    efforts: kind === 'chat' ? inferEfforts(cleanId) : [],
    defaultEffort: '',
    contextWindow: inferContextWindow(cleanId),
    search: desktop ? nativeSearch(host, cleanId) : undefined,
    sizes: isImage && !googleImage(host, cleanId) ? DEFAULT_IMAGE_SIZES : undefined,
    edit: isImage ? true : undefined,
  }
}

export function entryKey(connectionId: string, modelId: string) {
  return `${connectionId}::${modelId}`
}

export function createPoolEntry(conn: ProviderConnection, item: PoolCatalogItem): PoolEntry {
  return {
    id: entryKey(conn.id, item.id),
    connectionId: conn.id,
    modelId: item.id,
    kind: item.kind,
    enabled: true,
    vision: item.vision,
    efforts: [...item.efforts],
    defaultEffort: item.defaultEffort,
    contextWindow: item.contextWindow,
    protocol: conn.protocol,
    search: item.search,
    sizes: item.sizes ? [...item.sizes] : undefined,
    edit: item.edit,
  }
}

export function addEntriesToPool(
  state: ProviderPoolState,
  connectionId: string,
  items: PoolCatalogItem[]
): ProviderPoolState {
  const conn = state.connections.find((c) => c.id === connectionId)
  if (!conn || !items.length) return state
  const existing = new Set(state.entries.map((e) => e.id))
  const added: PoolEntry[] = []
  for (const item of items) {
    const id = entryKey(connectionId, item.id)
    if (existing.has(id)) continue
    existing.add(id)
    added.push(createPoolEntry(conn, item))
  }
  if (!added.length) return state
  return { ...state, entries: [...state.entries, ...added] }
}

export function removeEntryFromPool(state: ProviderPoolState, entryId: string): ProviderPoolState {
  const entries = state.entries.filter((e) => e.id !== entryId)
  return entries.length === state.entries.length ? state : { ...state, entries }
}

export function updatePoolEntry(
  state: ProviderPoolState,
  entryId: string,
  patch: Partial<Omit<PoolEntry, 'id' | 'connectionId' | 'modelId'>>
): ProviderPoolState {
  return {
    ...state,
    entries: state.entries.map((e) => (e.id === entryId ? { ...e, ...patch } : e)),
  }
}

export function removeConnectionFromPool(state: ProviderPoolState, connectionId: string): ProviderPoolState {
  return {
    connections: state.connections.filter((c) => c.id !== connectionId),
    entries: state.entries.filter((e) => e.connectionId !== connectionId),
  }
}

export function updateConnectionInPool(
  state: ProviderPoolState,
  connectionId: string,
  patch: Partial<Pick<ProviderConnection, 'name' | 'enabled' | 'protocol' | 'catalog'>>
): ProviderPoolState {
  return {
    ...state,
    connections: state.connections.map((c) => (c.id === connectionId ? { ...c, ...patch } : c)),
  }
}

function buildModelFromEntry(conn: ProviderConnection, entry: PoolEntry, forImage: boolean): Model {
  const description =
    conn.preset === 'deepseek' || conn.host === 'api.deepseek.com'
      ? `DeepSeek 官方 · ${conn.host}`
      : `${conn.host} · 直连`
  const isGoogleNativeImg = googleImage(conn.host, entry.modelId)
  const configuredSizes = entry.sizes?.length ? entry.sizes : DEFAULT_IMAGE_SIZES
  const imageSizes = isGoogleNativeImg ? [] : configuredSizes
  return {
    external: true,
    group: conn.name,
    providerId: conn.id,
    providerHost: conn.host,
    providerName: conn.name,
    poolId: entry.id,
    poolKind: entry.kind,
    name: entry.modelId,
    description,
    contextWindow: entry.contextWindow,
    defaultEffort: entry.defaultEffort || undefined,
    protocol: entry.protocol || conn.protocol || undefined,
    capabilities: {
      vision: forImage ? false : entry.vision,
      efforts: forImage ? [] : entry.efforts,
      search: forImage ? undefined : entry.search,
      edit: forImage ? true : entry.edit,
      sizes: forImage ? imageSizes : entry.sizes,
    },
  }
}

export function poolModels(state: ProviderPoolState): { chat: Model[]; image: Model[] } {
  const activeConns = new Map(state.connections.filter((c) => c.enabled).map((c) => [c.id, c]))
  const chat: Model[] = []
  const image: Model[] = []
  for (const entry of state.entries) {
    if (!entry.enabled) continue
    const conn = activeConns.get(entry.connectionId)
    if (!conn) continue
    // Every pooled model is selectable for image generation; native
    // Google Interactions-only image models stay image-only so chat isn't broken.
    image.push(buildModelFromEntry(conn, entry, true))
    if (!googleImage(conn.host, entry.modelId)) {
      chat.push(buildModelFromEntry(conn, entry, false))
    }
  }
  return { chat, image }
}

export function toLegacyProvider(state: ProviderPoolState): Provider | undefined {
  const active = state.connections.filter((c) => c.enabled)
  if (!active.length) return undefined
  const models = poolModels(state)
  return {
    id: active[0].id,
    name: active.length === 1 ? active[0].name : `${active.length} 个自定义分组`,
    host: active.length === 1 ? active[0].host : active.map((c) => c.name).join(' / '),
    chat: models.chat,
    image: models.image,
  }
}
