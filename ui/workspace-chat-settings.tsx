import {
  ChevronRight,
  Image as ImageIcon,
  MessageCircle,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import '@/features/workbench/creative.css'
import '@/features/workbench/phone.css'
import { Picker } from '@/features/workbench/picker'
import { formatContextTokens } from '@/features/workbench/provider-pool'
import type { Kind, Model, Settings } from '@/features/workbench/session'
import { useAnimatedOpen } from './use-animated-open'

const EFFORT_LABELS: Record<string, string> = {
  none: '关闭推理',
  minimal: '极轻推理',
  low: '低推理',
  medium: '中推理',
  high: '高推理',
  xhigh: '超高推理',
  max: '最大推理',
}

const legacyKey = (m: Model) => `${m.group}::${m.name}`
export const modelOptionKey = (m: Model) =>
  m.external && m.providerId ? JSON.stringify([m.providerId, m.group, m.name]) : legacyKey(m)

export function modelForKey(models: Model[], key: string) {
  const match = models.find((m) => modelOptionKey(m) === key)
  if (match) return match
  const legacy = models.filter((m) => legacyKey(m) === key)
  return legacy.length === 1 ? legacy[0] : undefined
}

export type ModelBarProps = {
  chatModels: Model[]
  imageModels: Model[]
  preferences: Settings
  loading: boolean
  failure: string
  refresh: () => void
  apply: (patch: Partial<Settings>) => void
}

export function WorkspaceModelBar(
  p: ModelBarProps & {
    busy: boolean
    settings: boolean
    hasDialogue: boolean
    active: boolean
    onToggleSettings: () => void
    onOpenGlobalProviders: () => void
    onClearDialogue: () => void
  }
) {
  const [picker, open] = useState<Kind>()
  const menu = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const { preferences, settings, onToggleSettings } = p
  const { rendered: settingsRendered, closing: settingsClosing } = useAnimatedOpen(settings, 140)
  const { chat, image, favorites = [] } = preferences

  useEffect(() => {
    if (p.busy || !p.active) open(undefined)
  }, [p.busy, p.active])

  useEffect(() => {
    if (!settings) return
    const ctrl = new AbortController()
    const close = () => onToggleSettings()
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target instanceof Node && !menu.current?.contains(e.target)) close()
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) {
          e.preventDefault()
          e.stopImmediatePropagation()
          close()
          toggle.current?.focus()
        }
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.target instanceof Node && !menu.current?.contains(e.target)) close()
      },
      { signal: ctrl.signal, capture: true, passive: true }
    )
    window.addEventListener('blur', close, { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [settings, onToggleSettings])

  const openPicker = (kind: Kind) => {
    if (settings) onToggleSettings()
    open(kind)
  }

  const effortLabel = preferences.effort ? EFFORT_LABELS[preferences.effort] || preferences.effort : '标准推理'
  const contextLabel = formatContextTokens(preferences.budget) || '32K'
  const chatHoverTip = `${effortLabel} · ${contextLabel}`
  const chatTitle = chat ? `${chat.name} · ${chatHoverTip}` : '选择对话模型'
  const imageTitle = image ? `${image.name}${image.group ? ` · ${image.group}` : ''}` : '选择生图模型'

  return (
    <div className="ws-config" ref={menu}>
      <button
        type="button"
        ref={toggle}
        className="ws-config-trigger"
        aria-label="创作配置"
        title={`对话：${chat?.name || '未选'}（${chatHoverTip}） · 生图：${image?.name || '未选'}`}
        aria-expanded={settings}
        disabled={p.busy}
        onClick={onToggleSettings}
      >
        <SlidersHorizontal />
        <span>配置</span>
      </button>

      {settingsRendered && (
        <div
          className="agent-settings ws-config-pop"
          data-state={settingsClosing ? 'closing' : 'open'}
          role="group"
          aria-label="模型与创作配置"
        >
          <button
            type="button"
            className="ws-model-row single-line"
            aria-label="选择对话模型"
            title={chatTitle}
            data-hover-tip={chatHoverTip}
            onClick={() => openPicker('chat')}
          >
            <MessageCircle />
            <span className="ws-model-name">{chat?.name || '选择对话模型'}</span>
            <em className="ws-model-hover-pill">{chatHoverTip}</em>
            <ChevronRight />
          </button>
          <button
            type="button"
            className="ws-model-row single-line"
            aria-label="选择生图模型"
            title={imageTitle}
            onClick={() => openPicker('image')}
          >
            <ImageIcon />
            <span className="ws-model-name">{image?.name || '选择生图模型'}</span>
            <ChevronRight />
          </button>
          <hr />
          <button
            type="button"
            disabled={!p.hasDialogue}
            onClick={() => {
              onToggleSettings()
              p.onClearDialogue()
            }}
          >
            <Trash2 />
            <span>清空对话记录</span>
          </button>
        </div>
      )}

      {picker &&
        createPortal(
          <div className="studio ws-model-host">
            <Picker
              key={picker}
              kind={picker}
              selected={picker === 'chat' ? chat : image}
              settings={preferences}
              models={picker === 'chat' ? p.chatModels : p.imageModels}
              loading={p.loading}
              failure={p.failure}
              refresh={p.refresh}
              favorites={favorites}
              favorite={(ids) => p.apply({ favorites: ids })}
              focusGroup={false}
              desktopContext
              onManageProviders={() => {
                open(undefined)
                p.onOpenGlobalProviders()
              }}
              close={() => open(undefined)}
              apply={({ settings: patch }) => {
                p.apply(patch)
                open(undefined)
              }}
            />
          </div>,
          document.body
        )}
    </div>
  )
}
