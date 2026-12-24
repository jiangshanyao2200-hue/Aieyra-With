import { Check, Folder, HelpCircle, Send } from 'lucide-react'
import { useEffect, useState, type KeyboardEvent } from 'react'
import type { ImageContainer, Work } from '../works'
import type { AskUserAnswer, AskUserOption, AskUserRequest } from './ask-user'

type Props = {
  request: AskUserRequest
  works: Work[]
  containers: ImageContainer[]
  onFocusWork: (id: string) => void
  onSubmit: (answer: AskUserAnswer) => void
}

function resolveOptionPreview(
  option: AskUserOption,
  works: Work[],
  containers: ImageContainer[]
): { thumb?: string; focusId?: string; isContainer?: boolean } {
  if (!option.workCode) return {}
  const upper = option.workCode.toUpperCase()
  const work = works.find((w) => w.code.toUpperCase() === upper)
  if (work) {
    return {
      focusId: work.containerId || work.id,
      thumb: work.kind === 'image' ? work.images.find((s) => s.src)?.src : undefined,
    }
  }
  const container = containers.find((c) => c.code.toUpperCase() === upper)
  if (!container) return {}
  const firstImg = works.find((w) => w.containerId === container.id && w.kind === 'image')
  return {
    focusId: container.id,
    isContainer: true,
    thumb: firstImg?.kind === 'image' ? firstImg.images.find((s) => s.src)?.src : undefined,
  }
}

export function AskUserCard({ request, works, containers, onFocusWork, onSubmit }: Props) {
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [customText, setCustomText] = useState('')

  useEffect(() => {
    setSelectedIds([])
    setCustomText('')
  }, [request.id])

  function toggleOption(option: AskUserOption, focusId?: string) {
    if (focusId) onFocusWork(focusId)
    setSelectedIds((prev) => {
      if (request.allowMultiple) {
        return prev.includes(option.id) ? prev.filter((id) => id !== option.id) : [...prev, option.id]
      }
      return prev.includes(option.id) ? [] : [option.id]
    })
  }

  const trimmed = customText.trim()
  const canSubmit = selectedIds.length > 0 || trimmed.length > 0

  function submit() {
    if (!canSubmit) return
    const chosen = request.options.filter((o) => selectedIds.includes(o.id))
    onSubmit({
      selectedIds: chosen.map((o) => o.id),
      selectedLabels: chosen.map((o) => o.label),
      selectedWorkCodes: chosen.map((o) => o.workCode).filter((c): c is string => !!c),
      ...(trimmed ? { customText: trimmed } : {}),
    })
  }

  function handleCustomKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.key !== 'Enter') return
    e.preventDefault()
    submit()
  }

  return (
    <section className="ws-ask-card" role="region" aria-label="Agent 确认提问">
      <header className="ws-ask-head">
        <HelpCircle />
        <span>需要你确认</span>
        {request.allowMultiple && <em className="ws-ask-tag">可多选</em>}
      </header>
      <p className="ws-ask-q">{request.question}</p>
      {request.detail && <small className="ws-ask-detail">{request.detail}</small>}

      {request.options.length > 0 && (
        <div className="ws-ask-options" role="group" aria-label="可选项列表">
          {request.options.map((opt) => {
            const active = selectedIds.includes(opt.id)
            const preview = resolveOptionPreview(opt, works, containers)
            return (
              <button
                key={opt.id}
                type="button"
                className={`ws-ask-opt${active ? ' active' : ''}`}
                aria-pressed={active}
                onClick={() => toggleOption(opt, preview.focusId)}
              >
                {preview.thumb ? (
                  <img className="ws-ask-thumb" src={preview.thumb} alt={opt.label} />
                ) : preview.isContainer ? (
                  <span className="ws-ask-thumb icon" aria-hidden="true">
                    <Folder />
                  </span>
                ) : null}
                <span className="ws-ask-opt-text">
                  <span className="ws-ask-opt-title">
                    {opt.workCode && <em className="work-code">{opt.workCode}</em>}
                    <b>
                      {opt.workCode
                        ? opt.label.replace(
                            new RegExp(
                              `^${opt.workCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[·\\-—:]?\\s*`,
                              'i'
                            ),
                            ''
                          ) || opt.label
                        : opt.label}
                    </b>
                  </span>
                  {opt.description && <small>{opt.description}</small>}
                </span>
                <span className="ws-ask-check" aria-hidden="true">
                  {active && <Check />}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {request.allowCustom && (
        <input
          type="text"
          className="ws-ask-input"
          aria-label="自定义回复"
          placeholder={request.placeholder || '或输入自定义要求 / 补充说明…'}
          value={customText}
          onChange={(e) => setCustomText(e.target.value)}
          onKeyDown={handleCustomKey}
        />
      )}

      <footer className="ws-ask-foot">
        <small>{request.allowMultiple ? '可勾选多项或直接输入回复' : '点选一项或直接输入回复'}</small>
        <button
          type="button"
          className="ws-ask-submit"
          aria-label="确认回复"
          disabled={!canSubmit}
          onClick={submit}
        >
          <Send />
          <span>确认回复</span>
        </button>
      </footer>
    </section>
  )
}
