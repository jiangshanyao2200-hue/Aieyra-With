import { ArrowLeft, Check } from 'lucide-react'
import { useState } from 'react'
import { local } from './local'
import {
  ALL_EFFORTS,
  CONTEXT_PRESETS,
  formatContextTokens,
  parseContextInput,
  type PoolEntry,
  type PoolModelKind,
  type ProviderConnection,
  type ProviderProtocol,
} from './provider-pool'

const effortLabels: Record<string, string> = {
  none: '关闭',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

export function ProviderModelEditor({
  connection,
  entry,
  onSave,
  onBack,
}: {
  connection: ProviderConnection
  entry: PoolEntry
  onSave: (patch: Partial<Omit<PoolEntry, 'id' | 'connectionId' | 'modelId'>>) => void
  onBack: () => void
}) {
  const [kind, setKind] = useState<PoolModelKind>(entry.kind)
  const [vision, setVision] = useState(entry.vision)
  const [efforts, setEfforts] = useState<string[]>(entry.efforts)
  const [defaultEffort, setDefaultEffort] = useState(entry.defaultEffort)
  const [contextWindow, setContextWindow] = useState(entry.contextWindow)
  const [ctxRaw, setCtxRaw] = useState(() => formatContextTokens(entry.contextWindow))
  const [ctxError, setCtxError] = useState('')
  const [protocol, setProtocol] = useState<ProviderProtocol>(entry.protocol)

  const toggleEffort = (level: string) => {
    setEfforts((prev) => {
      const next = prev.includes(level)
        ? prev.filter((item) => item !== level)
        : ALL_EFFORTS.filter((item) => item === level || prev.includes(item))
      if (defaultEffort && !next.includes(defaultEffort)) setDefaultEffort('')
      return next
    })
  }

  const pickPresetContext = (tokens: number) => {
    setContextWindow(tokens)
    setCtxRaw(formatContextTokens(tokens))
    setCtxError('')
  }

  const handleContextText = (raw: string) => {
    setCtxRaw(raw)
    const parsed = parseContextInput(raw)
    if (parsed) {
      setContextWindow(parsed)
      setCtxError('')
    } else {
      setCtxError('请输入 4K 至 2M 之间的数值，如 128K 或 1M')
    }
  }

  return (
    <section className="pool-editor" aria-label="模型参数配置">
      <button
        type="button"
        className="setting-back"
        onClick={onBack}
        aria-label="返回模型池"
      >
        <ArrowLeft />
        <span>
          <small>{connection.name} · {connection.host}</small>
          <strong dir="auto" title={entry.modelId}>{entry.modelId}</strong>
        </span>
      </button>

      <div className="pool-editor-body">
        <div className="setting-row" role="group" aria-label="模型类别">
          <b>用途</b>
          <div>
            {(
              [
                ['chat', '对话'],
                ['image', '生图'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={kind === id}
                onClick={() => setKind(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row" role="group" aria-label="可用推理强度">
              <b>推理档位</b>
              <div>
                {ALL_EFFORTS.map((level) => (
                  <button
                    key={level}
                    type="button"
                    aria-pressed={efforts.includes(level)}
                    onClick={() => toggleEffort(level)}
                  >
                    {effortLabels[level]}
                  </button>
                ))}
              </div>
            </div>

            {efforts.length > 0 && (
              <div className="setting-row" role="group" aria-label="默认推理强度">
                <b>默认强度</b>
                <div>
                  <button
                    type="button"
                    aria-pressed={!defaultEffort}
                    onClick={() => setDefaultEffort('')}
                  >
                    默认
                  </button>
                  {efforts.map((level) => (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={defaultEffort === level}
                      onClick={() => setDefaultEffort(level)}
                    >
                      {effortLabels[level]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="pool-context-block">
              <div className="pool-context-head">
                <b>上下文参数</b>
                <input
                  type="text"
                  aria-label="模型上下文长度"
                  value={ctxRaw}
                  onChange={(e) => handleContextText(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <div className="pool-presets" role="group" aria-label="上下文快捷档位">
                {CONTEXT_PRESETS.map((tokens) => (
                  <button
                    key={tokens}
                    type="button"
                    aria-pressed={contextWindow === tokens}
                    onClick={() => pickPresetContext(tokens)}
                  >
                    {formatContextTokens(tokens)}
                  </button>
                ))}
              </div>
              {ctxError && <p role="alert">{ctxError}</p>}
            </div>

            <label className="sheet-line pool-switch-row">
              <span>视觉识图</span>
              <input
                type="checkbox"
                checked={vision}
                onChange={(e) => setVision(e.target.checked)}
              />
            </label>

            {local && (
              <div className="setting-row" role="group" aria-label="接口协议">
                <b>协议</b>
                <div>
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
                      aria-pressed={protocol === id}
                      onClick={() => setProtocol(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
      </div>

      <div className="sheet-foot">
        <button type="button" className="plain" onClick={onBack}>
          返回
        </button>
        <button
          type="button"
          className="primary"
          disabled={!!ctxError}
          onClick={() => {
            onSave({
              kind,
              vision: kind === 'chat' ? vision : false,
              efforts,
              defaultEffort,
              contextWindow,
              protocol,
            })
            onBack()
          }}
        >
          <Check />
          保存参数
        </button>
      </div>
    </section>
  )
}
