import { Check, Copy, Heart, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IMAGE_GRADES, type ImageFeedback, type ImageGrade, type ImageSlot } from '../works'
import { estimateDataUrlBytes, formatFileBytes } from './canvas-layout'
import { useAnimatedOpen } from '../use-animated-open'

const GRADE_TONES: Record<ImageGrade, string> = {
  C: 'tier-c',
  B: 'tier-b',
  A: 'tier-a',
  S: 'tier-s',
  SR: 'tier-sr',
  SSR: 'tier-ssr',
}

export type HeartInfoProps = {
  workId: string
  workCode?: string
  workTitle?: string
  slot?: ImageSlot
  feedback?: ImageFeedback
  disabled?: boolean
  /** 'card' sits top-right on a canvas card (portaled to body at 1:1 native DPR); 'viewer' sits bottom-left inside image viewer and opens upward */
  variant?: 'card' | 'viewer'
  /** Controlled open trigger increment (e.g. from right-click "图片信息与评价") */
  openSignal?: number
  onChange: (patch: Partial<ImageFeedback>) => void
}

function resolveDimensions(slot?: ImageSlot): string {
  if (slot?.width && slot?.height) return `${slot.width} × ${slot.height}`
  if (slot?.meta?.size) return slot.meta.size.replace('x', ' × ')
  return ''
}

function resolveFormat(slot?: ImageSlot): string {
  if (slot?.meta?.format) return slot.meta.format.toUpperCase()
  const src = slot?.src || ''
  if (src.startsWith('data:image/png')) return 'PNG'
  if (src.startsWith('data:image/jpeg')) return 'JPG'
  if (src.startsWith('data:image/webp')) return 'WEBP'
  return ''
}

const POP_WIDTH = 304
const POP_MARGIN = 10

export function HeartInfoButton({
  workId,
  workCode,
  workTitle,
  slot,
  feedback,
  disabled,
  variant = 'card',
  openSignal = 0,
  onChange,
}: HeartInfoProps) {
  const [open, setOpen] = useState(false)
  const { rendered: popRendered, closing: popClosing } = useAnimatedOpen(open, 140)
  const [commentDraft, setCommentDraft] = useState(feedback?.comment ?? '')
  const [copied, setCopied] = useState(false)
  const [portalPos, setPortalPos] = useState<{ left: number; top: number; flipped: boolean }>()
  const rootRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const prevSignal = useRef(openSignal)

  const usePortal = variant === 'card' && typeof document !== 'undefined'

  const updatePortalPosition = useCallback(() => {
    if (!usePortal || !btnRef.current) return
    const rect = btnRef.current.getBoundingClientRect()
    const popH = popRef.current?.offsetHeight || 310
    const vw = window.innerWidth
    const vh = window.innerHeight
    let left = Math.round(rect.right - POP_WIDTH)
    left = Math.max(POP_MARGIN, Math.min(vw - POP_WIDTH - POP_MARGIN, left))
    const spaceBelow = vh - rect.bottom - POP_MARGIN
    const spaceAbove = rect.top - POP_MARGIN
    const flipped = spaceBelow < popH && spaceAbove > spaceBelow
    const rawTop = flipped ? rect.top - popH - 8 : rect.bottom + 8
    const top = Math.round(Math.max(POP_MARGIN, Math.min(vh - popH - POP_MARGIN, rawTop)))
    setPortalPos({ left, top, flipped })
  }, [usePortal])

  useEffect(() => {
    if (openSignal && openSignal !== prevSignal.current) {
      prevSignal.current = openSignal
      setOpen(true)
    }
  }, [openSignal])

  useEffect(() => {
    if (open) setCommentDraft(feedback?.comment ?? '')
  }, [open, feedback?.comment])

  useLayoutEffect(() => {
    if (!open || !usePortal) return
    updatePortalPosition()
    const raf = requestAnimationFrame(updatePortalPosition)
    return () => cancelAnimationFrame(raf)
  }, [open, usePortal, updatePortalPosition])

  useEffect(() => {
    if (!open) return
    const ctrl = new AbortController()
    const close = () => setOpen(false)
    const onDown = (e: Event) => {
      if (
        e.target instanceof Node &&
        !rootRef.current?.contains(e.target) &&
        !popRef.current?.contains(e.target)
      ) {
        close()
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopImmediatePropagation()
        close()
        btnRef.current?.focus()
      }
    }
    const onWheelOutside = (e: Event) => {
      if (e.target instanceof Node && !popRef.current?.contains(e.target)) {
        close()
      }
    }
    window.addEventListener('pointerdown', onDown, { signal: ctrl.signal, capture: true })
    window.addEventListener('keydown', onKey, { signal: ctrl.signal, capture: true })
    window.addEventListener('wheel', onWheelOutside, { signal: ctrl.signal, capture: true, passive: true })
    window.addEventListener('blur', close, { signal: ctrl.signal })
    if (usePortal) {
      window.addEventListener('resize', updatePortalPosition, { signal: ctrl.signal })
    }
    return () => ctrl.abort()
  }, [open, usePortal, updatePortalPosition])

  const grade = feedback?.grade
  const gradeIndex = grade ? IMAGE_GRADES.indexOf(grade) : 2
  const hasComment = !!feedback?.comment?.trim()
  const rated = Boolean(grade || hasComment)

  const dims = resolveDimensions(slot)
  const fmt = resolveFormat(slot)
  const sizeLabel = slot?.src ? formatFileBytes(estimateDataUrlBytes(slot.src)) : ''
  const promptText = slot?.prompt?.trim() || ''

  async function copyPrompt() {
    if (!promptText) return
    try {
      await navigator.clipboard.writeText(promptText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      /* clipboard may be blocked in restricted context */
    }
  }

  function saveComment() {
    onChange({ comment: commentDraft.trim() })
    setOpen(false)
  }

  const popoverNode = popRendered ? (
    <div
      ref={popRef}
      data-state={popClosing ? 'closing' : 'open'}
      className={`ws-heart-pop ${
        usePortal
          ? `pop-portal${portalPos?.flipped ? ' is-flipped' : ''}`
          : variant === 'viewer'
            ? 'pop-up'
            : 'pop-card'
      }`}
      style={
        usePortal
          ? {
              left: portalPos?.left ?? -9999,
              top: portalPos?.top ?? -9999,
              visibility: portalPos ? 'visible' : 'hidden',
            }
          : undefined
      }
      role="dialog"
      aria-label="图片评级与信息"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* Tier Pills + Single C–SSR Slider (Aieyra OS style, zero redundant score) */}
      <div className="ws-tier-strip" role="group" aria-label="满意度评级">
        {IMAGE_GRADES.map((g) => (
          <button
            key={g}
            type="button"
            className={grade === g ? `active ${GRADE_TONES[g]}` : ''}
            aria-pressed={grade === g}
            onClick={() => onChange({ grade: grade === g ? ('' as ImageGrade) : g })}
          >
            {g}
          </button>
        ))}
      </div>
      <div className="ws-tier-slider-row">
        <input
          type="range"
          min={0}
          max={IMAGE_GRADES.length - 1}
          step={1}
          aria-label="满意度评级滑动条"
          value={gradeIndex}
          onChange={(e) => onChange({ grade: IMAGE_GRADES[Number(e.target.value)] })}
        />
        {grade && (
          <button
            type="button"
            className="ws-rate-clear"
            aria-label="清除评级"
            title="清除评级"
            onClick={() => onChange({ grade: '' as ImageGrade })}
          >
            <X />
          </button>
        )}
      </div>

      {/* Concise Comment Box */}
      <form
        className="ws-heart-comment"
        onSubmit={(e) => {
          e.preventDefault()
          saveComment()
        }}
      >
        <textarea
          rows={2}
          maxLength={500}
          aria-label="输入图片评价"
          placeholder="写给 Eyra 的评价"
          value={commentDraft}
          onChange={(e) => setCommentDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              saveComment()
            }
          }}
        />
        <div className="ws-heart-comment-foot">
          <small>{commentDraft.length} / 500</small>
          <button type="submit" className="film-primary" aria-label="保存评价">
            保存
          </button>
        </div>
      </form>

      {/* Integrated Image Info + Copyable Prompt */}
      <div className="ws-heart-info">
        <div className="ws-info-title-row">
          {workCode && <em className="work-code">{workCode}</em>}
          {workTitle && <strong title={workTitle}>{workTitle}</strong>}
        </div>
        <div className="ws-info-chips">
          {dims && <span>{dims}</span>}
          {sizeLabel && <span>{sizeLabel}</span>}
          {fmt && <span>{fmt}</span>}
          {slot?.meta?.model && <span title={slot.meta.model}>{slot.meta.model}</span>}
        </div>
        <div className="ws-info-prompt-box">
          <div className="ws-info-prompt-head">
            <small>提示词</small>
            {promptText && (
              <button type="button" className="ws-copy-prompt" onClick={() => void copyPrompt()}>
                {copied ? <Check /> : <Copy />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            )}
          </div>
          <p className={promptText ? '' : 'empty'}>{promptText || '暂无提示词'}</p>
        </div>
      </div>
    </div>
  ) : null

  return (
    <div
      ref={rootRef}
      className={`ws-heart-wrap is-${variant}${open ? ' is-open' : ''}`}
      data-work-id={workId}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button
        ref={btnRef}
        type="button"
        className={`ws-heart-btn${rated ? ' rated' : ''}${grade ? ` ${GRADE_TONES[grade]}` : ''}`}
        aria-label="图片信息与评级"
        aria-expanded={open}
        title={
          [
            grade ? `评级 ${grade}` : '信息与评级',
            dims,
            sizeLabel,
          ]
            .filter(Boolean)
            .join(' · ')
        }
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <Heart className={rated ? 'filled' : undefined} />
        {grade && <span className="ws-heart-tier">{grade}</span>}
      </button>

      {usePortal && popoverNode ? createPortal(popoverNode, document.body) : popoverNode}
    </div>
  )
}
