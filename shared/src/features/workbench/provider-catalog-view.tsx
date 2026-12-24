import { ArrowLeft, Check, Play, Plus, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { local } from './local'
import { allowProviderModel } from './provider'
import { probeProviderModel, refreshProviderConnection } from './provider-manage'
import {
  createManualCatalogItem,
  entryKey,
  formatContextTokens,
  type PoolCatalogItem,
  type PoolEntry,
  type ProbeResult,
  type ProviderConnection,
} from './provider-pool'
import type { Model } from './session'

type TestState = {
  status: 'testing' | 'ok' | 'fail'
  ms?: number
  reply?: string
  error?: string
  started?: number
}

const MAX_PARALLEL = 4

function formatLatency(ms?: number) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

export function ProviderCatalogView({
  user,
  connection,
  entries,
  onAddItems,
  onRemoveEntry,
  onCatalogUpdated,
  onTestRecorded,
  onBack,
  onUsePool,
}: {
  user: number
  connection: ProviderConnection
  entries: PoolEntry[]
  onAddItems: (items: PoolCatalogItem[]) => void
  onRemoveEntry: (entryId: string) => void
  onCatalogUpdated: (catalog: PoolCatalogItem[]) => void
  onTestRecorded: (entryId: string, result: ProbeResult) => void
  onBack: () => void
  onUsePool: () => void
}) {
  const [query, setQuery] = useState('')
  const [filterKind, setFilterKind] = useState<'all' | 'chat' | 'image' | 'pooled'>('all')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [tests, setTests] = useState<Map<string, TestState>>(() => new Map())
  const [refreshing, setRefreshing] = useState(false)
  const [manualId, setManualId] = useState('')
  const [status, setStatus] = useState('')
  const [showLimit, setShowLimit] = useState(120)
  const abortRef = useRef<AbortController | undefined>(undefined)

  useEffect(() => () => abortRef.current?.abort(), [])

  const pooledIds = useMemo(
    () => new Set(entries.filter((e) => e.connectionId === connection.id).map((e) => e.modelId)),
    [entries, connection.id]
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return connection.catalog.filter((item) => {
      if (filterKind === 'chat' && item.kind !== 'chat') return false
      if (filterKind === 'image' && item.kind !== 'image') return false
      if (filterKind === 'pooled' && !pooledIds.has(item.id)) return false
      return !q || item.id.toLowerCase().includes(q)
    })
  }, [connection.catalog, query, filterKind, pooledIds])

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((item) => selected.has(item.id))

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const item of filtered) next.delete(item.id)
      } else {
        for (const item of filtered) next.add(item.id)
      }
      return next
    })
  }

  const runProbeBatch = async (items: PoolCatalogItem[]) => {
    if (!items.length) return
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const queue = [...items]
    let active = 0
    setStatus(`正在测试 ${items.length} 个模型…`)

    const runOne = async (item: PoolCatalogItem) => {
      const started = Date.now()
      setTests((prev) => {
        const next = new Map(prev)
        next.set(item.id, { status: 'testing', started })
        return next
      })
      const model: Model = {
        external: true,
        group: connection.name,
        providerId: connection.id,
        providerHost: connection.host,
        providerName: connection.name,
        name: item.id,
        protocol: connection.protocol || undefined,
      }
      const res = await probeProviderModel(
        user,
        connection.id,
        { kind: item.kind, model },
        ctrl.signal
      )
      if (ctrl.signal.aborted) return
      setTests((prev) => {
        const next = new Map(prev)
        next.set(item.id, {
          status: res.ok ? 'ok' : 'fail',
          ms: res.ms,
          reply: res.reply,
          error: res.error,
        })
        return next
      })
      onTestRecorded(entryKey(connection.id, item.id), res)
    }

    await new Promise<void>((resolve) => {
      const pump = () => {
        if (ctrl.signal.aborted || (!queue.length && active === 0)) {
          resolve()
          return
        }
        while (!ctrl.signal.aborted && active < MAX_PARALLEL && queue.length) {
          const item = queue.shift()
          if (!item) break
          active++
          void runOne(item).finally(() => {
            active--
            pump()
          })
        }
      }
      pump()
    })
    if (!ctrl.signal.aborted) setStatus(`已完成 ${items.length} 个模型测试`)
  }

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    setStatus('正在刷新模型列表…')
    const ctrl = new AbortController()
    abortRef.current = ctrl
    try {
      const next = await refreshProviderConnection(user, connection.id, ctrl.signal)
      onCatalogUpdated(next)
      setStatus(`已获取 ${next.length} 个模型`)
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '刷新模型列表失败')
    } finally {
      setRefreshing(false)
    }
  }

  const handleAddManual = () => {
    const id = manualId.trim()
    if (!id || !/^[a-z\d_.:/@+-]{1,160}$/iu.test(id)) {
      setStatus('请输入合法的模型标识（字母、数字及 - _ . : / @ +）')
      return
    }
    allowProviderModel(connection.id, id)
    const existing = connection.catalog.find((c) => c.id === id)
    const item = existing ?? createManualCatalogItem(connection.baseUrl, id, !!local)
    if (!existing) {
      onCatalogUpdated([item, ...connection.catalog])
    }
    onAddItems([item])
    setManualId('')
    setStatus(`已手动加入模型池：${id}`)
  }

  const chosenItems = connection.catalog.filter((item) => selected.has(item.id))

  return (
    <section className="pool-catalog" aria-label="模型获取与测试">
      <div className="pool-catalog-head">
        <button
          type="button"
          className="setting-back"
          onClick={onBack}
          aria-label="返回分组管理"
        >
          <ArrowLeft />
          <span>
            <small>{connection.host} · {connection.keyMask}</small>
            <strong>{connection.name}</strong>
          </span>
        </button>
        <button
          type="button"
          className="plain pool-refresh-btn"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
        >
          <RefreshCw className={refreshing ? 'ey-spin' : undefined} />
          刷新
        </button>
      </div>

      <div className="pool-toolbar">
        <div className="find pool-find">
          <Search />
          <input
            type="search"
            placeholder="搜索模型名称"
            aria-label="搜索此分组模型"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setShowLimit(120)
            }}
            spellCheck={false}
            autoComplete="off"
          />
          {query && (
            <button
              type="button"
              className="icon"
              aria-label="清空模型搜索"
              onClick={() => setQuery('')}
            >
              <X />
            </button>
          )}
        </div>
        <div className="pool-batch-actions">
          <button
            type="button"
            className="plain"
            aria-pressed={allVisibleSelected}
            disabled={!filtered.length}
            onClick={toggleSelectAll}
          >
            {allVisibleSelected ? '取消全选' : '全选'}
          </button>
          <button
            type="button"
            className="plain"
            disabled={!chosenItems.length}
            onClick={() => void runProbeBatch(chosenItems)}
          >
            <Play />
            测试所选
          </button>
          <button
            type="button"
            className="plain pool-add-batch"
            disabled={!chosenItems.length}
            onClick={() => {
              onAddItems(chosenItems)
              setStatus(`已将 ${chosenItems.length} 个模型加入模型池`)
            }}
          >
            <Plus />
            加入模型池
          </button>
        </div>
      </div>

      <div className="pool-filter-row">
        <div className="pool-filter-pills" role="group" aria-label="模型筛选">
          {(
            [
              ['all', '全部'],
              ['chat', '对话'],
              ['image', '生图'],
              ['pooled', `已入池 ${pooledIds.size}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filterKind === id}
              onClick={() => {
                setFilterKind(id)
                setShowLimit(120)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="pool-manual-add">
          <input
            type="text"
            placeholder="手动输入模型 ID"
            aria-label="手动添加模型 ID"
            value={manualId}
            onChange={(e) => setManualId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleAddManual()
              }
            }}
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="button"
            className="plain"
            disabled={!manualId.trim()}
            onClick={handleAddManual}
          >
            <Plus />
            添加
          </button>
        </div>
      </div>

      <div className="pool-rows" role="list" aria-label="获取到的模型列表">
        {filtered.slice(0, showLimit).map((item) => {
          const inPool = pooledIds.has(item.id)
          const checked = selected.has(item.id)
          const probe = tests.get(item.id)
          return (
            <div
              key={item.id}
              className="pool-row"
              role="listitem"
              data-in-pool={inPool || undefined}
            >
              <label className="pool-row-check">
                <input
                  type="checkbox"
                  checked={checked}
                  aria-label={`勾选 ${item.id}`}
                  onChange={() => toggleSelect(item.id)}
                />
              </label>
              <div className="pool-row-main">
                <div className="pool-row-title">
                  <strong dir="auto" title={item.id}>{item.id}</strong>
                  <span className="pool-row-tags">
                    {item.kind === 'image' && <em>生图</em>}
                    {item.vision && <em>识图</em>}
                    {item.efforts.length > 0 && <em>推理</em>}
                    <em>{formatContextTokens(item.contextWindow)}</em>
                  </span>
                </div>
                {probe && (
                  <div className="pool-probe-line" data-state={probe.status}>
                    {probe.status === 'testing' && <span>正在测试连通性…</span>}
                    {probe.status === 'ok' && (
                      <span>
                        可用{formatLatency(probe.ms) ? ` · ${formatLatency(probe.ms)}` : ''}
                        {probe.reply ? ` · ${probe.reply}` : ''}
                      </span>
                    )}
                    {probe.status === 'fail' && (
                      <span>失败 · {probe.error || '无回应'}</span>
                    )}
                  </div>
                )}
              </div>
              <div className="pool-row-actions">
                <button
                  type="button"
                  className="plain pool-row-test"
                  aria-label={`测试 ${item.id}`}
                  disabled={probe?.status === 'testing'}
                  onClick={() => void runProbeBatch([item])}
                >
                  <Play />
                  测试
                </button>
                <button
                  type="button"
                  className="plain pool-row-toggle"
                  aria-label={inPool ? `从模型池移除 ${item.id}` : `加入模型池 ${item.id}`}
                  aria-pressed={inPool}
                  onClick={() => {
                    if (inPool) {
                      onRemoveEntry(entryKey(connection.id, item.id))
                      setStatus(`已移出模型池：${item.id}`)
                    } else {
                      onAddItems([item])
                      setStatus(`已加入模型池：${item.id}`)
                    }
                  }}
                >
                  {inPool ? <Check /> : <Plus />}
                  {inPool ? '已在池中' : '加入池'}
                </button>
              </div>
            </div>
          )
        })}
        {!filtered.length && (
          <p className="picker-empty">无匹配模型</p>
        )}
        {filtered.length > showLimit && (
          <button
            type="button"
            className="more"
            onClick={() => setShowLimit((n) => n + 120)}
          >
            显示更多（{showLimit} / {filtered.length}）
          </button>
        )}
      </div>

      <div className="sheet-foot pool-catalog-foot">
        <span className="pool-status" role="status">
          {status || `共 ${connection.catalog.length} 个模型 · 已入池 ${pooledIds.size} 个`}
        </span>
        <button
          type="button"
          className="primary"
          disabled={!pooledIds.size}
          onClick={onUsePool}
        >
          <Check />
          完成并选择模型
        </button>
      </div>
    </section>
  )
}
