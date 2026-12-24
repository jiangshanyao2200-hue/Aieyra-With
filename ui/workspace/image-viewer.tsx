import {
  ArrowLeft,
  ArrowRight,
  AtSign,
  BookmarkPlus,
  ChevronUp,
  Copy,
  Download,
  Maximize2,
  Minus,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent, type SyntheticEvent } from 'react'
import type { ExportImageFormat } from '../workspace-media'
import type { ImageFeedback, Work } from '../works'
import { copyImageToClipboard } from './canvas-render'
import { HeartInfoButton } from './rating-bar'

const MIN_SCALE = 0.05
const MAX_SCALE = 8
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

type ViewerProps = {
  work: Extract<Work, { kind: 'image' }>
  initialIndex?: number
  disabled?: boolean
  onClose: () => void
  onQuote: () => void
  onTrash: () => void
  onExport: (format?: ExportImageFormat, slotIndex?: number) => void
  onCreateTemplate: (slotIndex: number) => void
  onUpdateFeedback: (slotIndex: number, patch: Partial<ImageFeedback>) => void
}

export function BuiltinImageViewer({
  work,
  initialIndex = 0,
  disabled,
  onClose,
  onQuote,
  onTrash,
  onExport,
  onCreateTemplate,
  onUpdateFeedback,
}: ViewerProps) {
  const modalRef = useRef<HTMLDialogElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const saveMenuRef = useRef<HTMLDivElement>(null)
  const panRef = useRef<{ id: number; sx: number; sy: number; vx: number; vy: number } | null>(null)
  const [index, setIndex] = useState(Math.min(initialIndex, Math.max(0, work.images.length - 1)))
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [panning, setPanning] = useState(false)
  const [saveMenuOpen, setSaveMenuOpen] = useState(false)
  const [status, setStatus] = useState('')

  const safeIndex = Math.min(index, Math.max(0, work.images.length - 1))
  const slot = work.images[safeIndex] ?? work.images[0]
  const src = slot?.src || ''
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1

  useEffect(() => {
    const el = modalRef.current
    if (el && !el.open) el.showModal()
    return () => {
      if (el?.open) el.close()
    }
  }, [])

  useEffect(() => {
    if (!saveMenuOpen) return
    const ctrl = new AbortController()
    const closeMenu = () => setSaveMenuOpen(false)
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target instanceof Node && !saveMenuRef.current?.contains(e.target)) closeMenu()
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !e.isComposing) {
          e.preventDefault()
          e.stopImmediatePropagation()
          closeMenu()
        }
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.target instanceof Node && !saveMenuRef.current?.contains(e.target)) closeMenu()
      },
      { signal: ctrl.signal, capture: true, passive: true }
    )
    window.addEventListener('blur', closeMenu, { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [saveMenuOpen])

  const fitToStage = (size = natural) => {
    const stage = stageRef.current
    if (!stage || !size?.w || !size.h) {
      setView({ scale: 1, x: 0, y: 0 })
      return
    }
    const rect = stage.getBoundingClientRect()
    const scale = clamp(
      Math.min((rect.width - 36) / size.w, (rect.height - 36) / size.h, 1 / dpr),
      MIN_SCALE,
      MAX_SCALE
    )
    setView({ scale, x: 0, y: 0 })
  }

  const showActual = () => setView({ scale: 1 / dpr, x: 0, y: 0 })

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    setView((cur) => {
      const nextScale = clamp(cur.scale * factor, MIN_SCALE, MAX_SCALE)
      if (nextScale === cur.scale) return cur
      const rect = stageRef.current?.getBoundingClientRect()
      const px = rect && clientX !== undefined ? clientX - rect.left - rect.width / 2 : 0
      const py = rect && clientY !== undefined ? clientY - rect.top - rect.height / 2 : 0
      const ratio = nextScale / cur.scale
      return {
        scale: nextScale,
        x: px - (px - cur.x) * ratio,
        y: py - (py - cur.y) * ratio,
      }
    })
  }

  const handleCopy = async () => {
    if (!src) return
    try {
      await copyImageToClipboard(src)
      setStatus('已复制图片')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : '复制失败')
    }
  }

  useEffect(() => {
    if (!status) return
    const t = setTimeout(() => setStatus(''), 2200)
    return () => clearTimeout(t)
  }, [status])

  useEffect(() => {
    setNatural(null)
    setView({ scale: 1, x: 0, y: 0 })
  }, [src])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoomAt(e.deltaY > 0 ? 0.88 : 1.14, e.clientX, e.clientY)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [])

  const onImageLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const size = { w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 }
    setNatural(size)
    requestAnimationFrame(() => fitToStage(size))
  }

  const startPan = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    panRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }
    setPanning(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const movePan = (e: PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.id !== e.pointerId) return
    setView((cur) => ({ ...cur, x: pan.vx + e.clientX - pan.sx, y: pan.vy + e.clientY - pan.sy }))
  }

  const endPan = (e: PointerEvent<HTMLDivElement>) => {
    if (panRef.current?.id !== e.pointerId) return
    panRef.current = null
    setPanning(false)
  }

  const step = (delta: number) => {
    if (work.images.length <= 1) return
    setIndex((i) => (i + delta + work.images.length) % work.images.length)
  }

  const resolvedSlot = slot && natural ? { ...slot, width: slot.width || natural.w, height: slot.height || natural.h } : slot

  return (
    <dialog
      ref={modalRef}
      aria-label={'查看 ' + work.title}
      className="work-reader ws-img-viewer"
      onCancel={onClose}
      onKeyDown={(e) => {
        if (e.target instanceof Element && e.target.closest('input,textarea')) return
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
          e.preventDefault()
          void handleCopy()
          return
        }
        switch (e.key) {
          case '+':
          case '=': e.preventDefault(); zoomAt(1.15); break
          case '-': e.preventDefault(); zoomAt(0.87); break
          case '0': e.preventDefault(); fitToStage(); break
          case '1': e.preventDefault(); showActual(); break
          case 'ArrowRight': step(1); break
          case 'ArrowLeft': step(-1); break
        }
      }}
    >
      <header className="ws-viewer-head">
        <div className="ws-viewer-title">
          <em className="work-code">{work.code}</em>
          <strong>{work.title}</strong>
          {natural && <small>{natural.w} × {natural.h}</small>}
        </div>
        <div className="ws-viewer-tools" aria-label="图片查看工具">
          <button type="button" aria-label="缩小图片" title="缩小 (-)" onClick={() => zoomAt(0.87)}>
            <Minus />
          </button>
          <span className="ws-viewer-pct">{Math.round(view.scale * dpr * 100)}%</span>
          <button type="button" aria-label="放大图片" title="放大 (+)" onClick={() => zoomAt(1.15)}>
            <Plus />
          </button>
          <button type="button" aria-label="适配窗口" title="适配窗口 (0)" onClick={() => fitToStage()}>
            <Maximize2 />
          </button>
          <button type="button" aria-label="1:1 原始大小" title="原始大小 (1)" onClick={showActual}>
            1:1
          </button>
          <button type="button" aria-label="复制图片" title="复制图片 (Ctrl+C)" disabled={!src} onClick={() => void handleCopy()}>
            <Copy />
          </button>
          <button type="button" aria-label="关闭预览" title="关闭 (Esc)" onClick={onClose}>
            <X />
          </button>
        </div>
      </header>

      <div
        ref={stageRef}
        className={`ws-viewer-stage${panning ? ' panning' : ''}`}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onLostPointerCapture={endPan}
        onDoubleClick={() => (Math.abs(view.scale * dpr - 1) > 0.04 ? showActual() : fitToStage())}
      >
        {status && <div className="ws-viewer-status" role="status">{status}</div>}
        {src ? (
          <img
            src={src}
            alt={slot?.label || work.title}
            draggable={false}
            decoding="sync"
            onLoad={onImageLoad}
            onError={() => setStatus('图片数据损坏或无法解码')}
            style={{
              width: natural ? `${natural.w}px` : undefined,
              height: natural ? `${natural.h}px` : undefined,
              transform: `translate(-50%, -50%) translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
            }}
          />
        ) : (
          <div className="ws-viewer-empty">{slot?.error || '图片绘制中…'}</div>
        )}
      </div>

      {work.images.length > 1 && (
        <div className="ws-viewer-strip" aria-label="组图切换">
          <button type="button" aria-label="上一项" onClick={() => step(-1)}>
            <ArrowLeft />
          </button>
          <div className="ws-viewer-thumbs">
            {work.images.map((item, i) => (
              <button
                key={item.id || i}
                type="button"
                className={i === safeIndex ? 'active' : ''}
                aria-label={`查看第 ${i + 1} 张`}
                onClick={() => setIndex(i)}
              >
                {item.src ? <img src={item.src} alt="" /> : <span>{i + 1}</span>}
              </button>
            ))}
          </div>
          <button type="button" aria-label="下一项" onClick={() => step(1)}>
            <ArrowRight />
          </button>
        </div>
      )}

      <footer className="ws-viewer-foot">
        {/* Bottom-left unified Heart: expands in-place upwards with Grade slider, Review & Info */}
        <HeartInfoButton
          workId={work.id}
          workCode={work.code}
          workTitle={work.title}
          slot={resolvedSlot}
          feedback={slot?.feedback}
          disabled={disabled}
          variant="viewer"
          onChange={(patch) => onUpdateFeedback(safeIndex, patch)}
        />
        <div className="ws-viewer-actions">
          <button type="button" disabled={disabled} onClick={() => onCreateTemplate(safeIndex)}>
            <BookmarkPlus />
            存为模板
          </button>
          <button type="button" disabled={disabled} aria-label="引用这件作品" onClick={onQuote}>
            <AtSign />
            引用改图
          </button>
          <div className="ws-save-as" ref={saveMenuRef}>
            <button
              type="button"
              className="film-primary"
              disabled={!src || disabled}
              aria-label="另存为"
              aria-expanded={saveMenuOpen}
              onClick={() => setSaveMenuOpen((v) => !v)}
            >
              <Download />
              <span>另存为</span>
              <ChevronUp className={saveMenuOpen ? 'open' : undefined} />
            </button>
            {saveMenuOpen && (
              <div className="ws-save-pop" role="menu" aria-label="图片导出格式">
                <button
                  type="button"
                  role="menuitem"
                  aria-label="导出 PNG"
                  onClick={() => {
                    setSaveMenuOpen(false)
                    onExport('png', safeIndex)
                  }}
                >
                  PNG（无损原图）
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-label="导出 JPG"
                  onClick={() => {
                    setSaveMenuOpen(false)
                    onExport('jpeg', safeIndex)
                  }}
                >
                  JPG（通用压缩）
                </button>
                <button
                  type="button"
                  role="menuitem"
                  aria-label="导出 WEBP"
                  onClick={() => {
                    setSaveMenuOpen(false)
                    onExport('webp', safeIndex)
                  }}
                >
                  WEBP（轻量高清）
                </button>
              </div>
            )}
          </div>
          <button type="button" disabled={disabled} aria-label="移至回收站" title="移除到回收站" onClick={onTrash}>
            <Trash2 />
          </button>
        </div>
      </footer>
    </dialog>
  )
}
