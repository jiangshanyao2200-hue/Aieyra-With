import {
  Cable,
  Eye,
  EyeOff,
  ListChecks,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Dialog } from './dialog'
import { local } from './local'
import { disconnect, type Provider } from './provider'
import { addProviderConnection } from './provider-manage'
import { ProviderCatalogView } from './provider-catalog-view'
import { ProviderModelEditor } from './provider-model-editor'
import {
  addEntriesToPool,
  defaultGroupName,
  emptyPoolState,
  formatContextTokens,
  removeConnectionFromPool,
  removeEntryFromPool,
  toLegacyProvider,
  updateConnectionInPool,
  updatePoolEntry,
  type PoolCatalogItem,
  type PoolEntry,
  type ProbeResult,
  type ProviderConnection,
  type ProviderPoolState,
  type ProviderPreset,
} from './provider-pool'

const DEEPSEEK_URL = 'https://api.deepseek.com'

export function ProviderPanel({
  user,
  pool: externalPool,
  onPoolChange,
  onFinish,
  provider,
  close,
  done,
}: {
  user: number
  pool?: ProviderPoolState
  onPoolChange?: (next: ProviderPoolState) => void
  onFinish?: (focusGroup?: string, kind?: 'chat' | 'image') => void
  provider?: Provider
  close: () => void
  done?: (p?: Provider) => void
}) {
  const [localPool, setLocalPool] = useState<ProviderPoolState>(() => externalPool ?? emptyPoolState())
  const pool = externalPool ?? localPool
  const setPool = (updater: ProviderPoolState | ((prev: ProviderPoolState) => ProviderPoolState)) => {
    const next = typeof updater === 'function' ? updater(pool) : updater
    if (!externalPool) setLocalPool(next)
    onPoolChange?.(next)
  }

  const [preset, setPreset] = useState<ProviderPreset>('deepseek')
  const [groupName, setGroupName] = useState('DeepSeek')
  const [url, setUrl] = useState(DEEPSEEK_URL)
  const [protocol, setProtocol] = useState<'' | 'chat' | 'responses'>('')
  const [showKey, setShowKey] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [catalogConnId, setCatalogConnId] = useState<string>()
  const [editingEntryId, setEditingEntryId] = useState<string>()

  const keyInput = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])

  const activeCatalogConn: ProviderConnection | undefined = catalogConnId
    ? pool.connections.find((c) => c.id === catalogConnId)
    : undefined
  const editingEntry: PoolEntry | undefined = editingEntryId
    ? pool.entries.find((e) => e.id === editingEntryId)
    : undefined
  const editingConn: ProviderConnection | undefined = editingEntry
    ? pool.connections.find((c) => c.id === editingEntry.connectionId)
    : undefined

  const switchPreset = (next: ProviderPreset) => {
    setPreset(next)
    setProtocol('')
    if (next === 'deepseek') {
      setUrl(DEEPSEEK_URL)
      setGroupName('DeepSeek')
    } else {
      setUrl('')
      setGroupName('')
    }
    if (keyInput.current) keyInput.current.value = ''
    setError('')
  }

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !keyInput.current) return
    const secret = keyInput.current.value.trim()
    const trimmedUrl = url.trim()
    if (!trimmedUrl) {
      setError('请填写接口地址')
      return
    }
    if (!secret) {
      setError('请填写 API Key')
      return
    }
    const resolvedName = groupName.trim() || defaultGroupName(preset, trimmedUrl.startsWith('http') ? trimmedUrl : `https://${trimmedUrl}`)
    const ctrl = new AbortController()
    pending.current = ctrl
    setBusy(true)
    setError('')
    try {
      const req = addProviderConnection(
        user,
        {
          name: resolvedName,
          preset,
          baseUrl: trimmedUrl,
          key: secret,
          protocol: preset === 'relay' ? protocol : '',
        },
        ctrl.signal
      )
      keyInput.current.value = ''
      const conn = await req
      if (ctrl.signal.aborted) return
      const uniqueName = pool.connections.some((c) => c.name === conn.name)
        ? `${conn.name} (${pool.connections.filter((c) => c.name.startsWith(conn.name)).length + 1})`
        : conn.name
      const finalConn = uniqueName === conn.name ? conn : { ...conn, name: uniqueName }
      const nextState: ProviderPoolState = {
        ...pool,
        connections: [...pool.connections, finalConn],
      }
      setPool(nextState)
      setCatalogConnId(finalConn.id)
      if (preset === 'relay') {
        setGroupName('')
        setUrl('')
        setProtocol('')
      }
    } catch (reason) {
      if (!ctrl.signal.aborted) {
        setError(reason instanceof Error ? reason.message : '连接失败')
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false)
    }
  }

  const handleFinish = (conn?: ProviderConnection) => {
    if (done) {
      done(toLegacyProvider(pool))
      return
    }
    const targetConn = conn ?? [...pool.connections].reverse().find((c) => c.enabled)
    const connEntries = targetConn
      ? pool.entries.filter((e) => e.connectionId === targetConn.id && e.enabled)
      : pool.entries.filter((e) => e.enabled)
    const preferImage = !connEntries.some((e) => e.kind === 'chat') && connEntries.some((e) => e.kind === 'image')
    const preferredKind = preferImage ? 'image' : 'chat'
    onFinish?.(targetConn?.name, preferredKind)
  }

  const handleRecordTest = (entryId: string, result: ProbeResult) => {
    setPool((prev) =>
      updatePoolEntry(prev, entryId, {
        testedAt: Date.now(),
        testOk: result.ok,
        testMs: result.ms,
        testNote: result.ok ? result.reply : result.error,
      })
    )
  }

  if (editingEntry && editingConn) {
    return (
      <Dialog title="配置模型参数" close={close}>
        <ProviderModelEditor
          connection={editingConn}
          entry={editingEntry}
          onBack={() => setEditingEntryId(undefined)}
          onSave={(patch) => setPool((prev) => updatePoolEntry(prev, editingEntry.id, patch))}
        />
      </Dialog>
    )
  }
  const dialogTitle = activeCatalogConn ? `${activeCatalogConn.name} · 模型列表` : '自定义模型与模型池'
  return (
    <Dialog title={dialogTitle} close={close}>
      {activeCatalogConn ? (
        <ProviderCatalogView
          user={user}
          connection={activeCatalogConn}
          entries={pool.entries}
          onAddItems={(items: PoolCatalogItem[]) =>
            setPool((prev) => addEntriesToPool(prev, activeCatalogConn.id, items))
          }
          onRemoveEntry={(id) => setPool((prev) => removeEntryFromPool(prev, id))}
          onCatalogUpdated={(catalog) =>
            setPool((prev) => updateConnectionInPool(prev, activeCatalogConn.id, { catalog }))
          }
          onTestRecorded={handleRecordTest}
          onBack={() => setCatalogConnId(undefined)}
          onUsePool={() => handleFinish(activeCatalogConn)}
        />
      ) : (
        <div className="pool-manager">
          {!externalPool && provider && !pool.connections.length && (
            <div className="sheet-line">
              <strong>{provider.host}</strong>
              <button
                className="plain"
                type="button"
                onClick={() => {
                  disconnect()
                  done?.(undefined)
                }}
              >
                断开
              </button>
            </div>
          )}

          <form
            className="provider-form pool-connect-card"
            autoComplete="off"
            noValidate
            onSubmit={(e) => void handleConnect(e)}
          >
            <div className="pool-form-top">
              <div className="setting-row pool-preset-tabs" data-direct={local ? 'desktop' : undefined}>
                <b>服务</b>
                <div>
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={preset === 'deepseek'}
                    onClick={() => switchPreset('deepseek')}
                  >
                    DeepSeek
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={preset === 'relay'}
                    onClick={() => switchPreset('relay')}
                  >
                    中转站
                  </button>
                </div>
              </div>
              {local && preset === 'relay' && (
                <div className="pool-proto-row" role="group" aria-label="接口协议">
                  {(
                    [
                      ['', '自动'],
                      ['chat', 'Chat'],
                      ['responses', 'Responses'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id || 'auto'}
                      type="button"
                      disabled={busy}
                      aria-pressed={protocol === id}
                      onClick={() => setProtocol(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="provider-form-grid">
              <label>
                分组名称
                <input
                  type="text"
                  maxLength={48}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={preset === 'deepseek' ? 'DeepSeek' : '自定义名称（可选）'}
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  disabled={busy}
                />
              </label>

              <label>
                接口地址
                <input
                  placeholder="https://api.example.com"
                  required
                  autoComplete="off"
                  type="url"
                  value={url}
                  onChange={(e) => {
                    const nextUrl = e.target.value
                    setUrl(nextUrl)
                    if (preset === 'relay' && !groupName.trim()) {
                      try {
                        const probe = nextUrl.includes('://') ? nextUrl : `https://${nextUrl}`
                        const h = new URL(probe).host
                        if (h && h.includes('.')) setGroupName(h)
                      } catch {}
                    }
                  }}
                  disabled={busy}
                />
              </label>
            </div>

            <div className="pool-key-submit">
              <label className="pool-key-field">
                API Key
                <div className="provider-key-wrap">
                  <input
                    type={showKey ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    ref={keyInput}
                    disabled={busy}
                    maxLength={1024}
                    placeholder="sk-..."
                  />
                  <button
                    type="button"
                    className="icon provider-key-eye"
                    aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                    aria-pressed={showKey}
                    disabled={busy}
                    onClick={() => setShowKey((v) => !v)}
                  >
                    {showKey ? <EyeOff /> : <Eye />}
                  </button>
                </div>
              </label>
              <button type="submit" className="primary pool-fetch-btn" disabled={busy}>
                <Cable />
                {busy ? '连接中…' : '获取模型'}
              </button>
            </div>

            {error && <p role="alert">{error}</p>}
          </form>

          {pool.connections.length > 0 && (
            <section className="pool-section" aria-label="已添加的供应商分组">
              <div className="pool-section-head">
                <h3>已连接</h3>
                <small>{pool.connections.length}</small>
              </div>
              <div className="pool-conn-list">
                {pool.connections.map((conn) => {
                  const inPoolCount = pool.entries.filter(
                    (e) => e.connectionId === conn.id && e.enabled
                  ).length
                  return (
                    <div
                      key={conn.id}
                      className="pool-conn-card"
                      data-disabled={!conn.enabled || undefined}
                    >
                      <span className="pool-conn-dot" data-active={conn.enabled || undefined} aria-hidden="true" />
                      <div className="pool-conn-info">
                        <div className="pool-conn-title">
                          <strong>{conn.name}</strong>
                          {(conn.responses || conn.protocol === 'responses') && <em>Responses</em>}
                        </div>
                        <small>
                          {conn.host} · {conn.keyMask} · {inPoolCount} 在池
                        </small>
                      </div>
                      <div className="pool-conn-actions">
                        <label className="pool-toggle" title={conn.enabled ? '已启用' : '已禁用'}>
                          <input
                            type="checkbox"
                            checked={conn.enabled}
                            aria-label={`启用分组 ${conn.name}`}
                            onChange={(e) =>
                              setPool((prev) =>
                                updateConnectionInPool(prev, conn.id, {
                                  enabled: e.target.checked,
                                })
                              )
                            }
                          />
                        </label>
                        <button
                          type="button"
                          className="plain"
                          disabled={!conn.enabled}
                          onClick={() => setCatalogConnId(conn.id)}
                        >
                          <ListChecks />
                          模型列表
                        </button>
                        <button
                          type="button"
                          className="icon pool-conn-del"
                          aria-label={`移除分组 ${conn.name}`}
                          title="移除分组与密钥"
                          onClick={() => {
                            disconnect(conn.id)
                            setPool((prev) => removeConnectionFromPool(prev, conn.id))
                          }}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          <section className="pool-section" aria-label="统一模型池">
            <div className="pool-section-head">
              <h3>模型池</h3>
              <small>{pool.entries.length}</small>
            </div>
            {pool.entries.length > 0 ? (
              <div className="pool-chips">
                {pool.entries.map((entry) => {
                  const conn = pool.connections.find((c) => c.id === entry.connectionId)
                  return (
                    <div key={entry.id} className="pool-chip" data-kind={entry.kind}>
                      <button
                        type="button"
                        className="pool-chip-main"
                        aria-label={`配置模型 ${entry.modelId}`}
                        title="配置参数"
                        onClick={() => setEditingEntryId(entry.id)}
                      >
                        <span className="pool-chip-group">{conn?.name || '自定义'}</span>
                        <strong dir="auto">{entry.modelId}</strong>
                        <small>{formatContextTokens(entry.contextWindow)}</small>
                        {entry.efforts.length > 0 && <small>推理</small>}
                        {entry.kind === 'image' && <small>生图</small>}
                        <SlidersHorizontal className="pool-chip-edit" />
                      </button>
                      <button
                        type="button"
                        className="pool-chip-remove"
                        aria-label={`移出模型 ${entry.modelId}`}
                        title="移出"
                        onClick={() => setPool((prev) => removeEntryFromPool(prev, entry.id))}
                      >
                        <X />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="pool-empty">暂未加入模型</p>
            )}
          </section>

          {pool.entries.length > 0 && (
            <div className="sheet-foot">
              <button type="button" className="plain" onClick={close}>
                关闭
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => handleFinish()}
              >
                前往模型选择
              </button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
