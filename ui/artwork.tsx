import {
  AlertCircle,
  AtSign,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronUp,
  CodeXml,
  Download,
  Eye,
  FileText,
  Grid2x2,
  ChartNoAxesCombined,
  Image as Picture,
  LoaderCircle,
  Pencil,
  Presentation,
  Trash2,
  X,
} from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { extensions } from './office'
import { chartSVG, htmlPage } from './render-work'
import type { ExportImageFormat } from './workspace-media'
import { MarkdownView } from './workspace/markdown-view'
import {
  clean,
  documentWordCount,
  markdownToPages,
  type Work,
} from './works'

export const icons = {
  document: FileText,
  image: Picture,
  slides: Presentation,
  table: Grid2x2,
  chart: ChartNoAxesCombined,
  html: CodeXml,
} as const

export function details(w: Work): string {
  switch (w.kind) {
    case 'image': {
      const generating = w.images.filter((s) => s.status === 'generating').length
      if (generating) return `绘制中 · ${w.images.length - generating}/${w.images.length}`
      if (w.images.length > 1) return `${w.images.length} 张图片`
      const first = w.images[0]
      if (first?.meta?.size) return first.meta.size
      return first?.src ? '图片' : '空图片'
    }
    case 'document': {
      const words = documentWordCount(w.pages)
      return w.subtype === 'novel'
        ? `${w.pages.length} 章 · ${words} 字`
        : `${words} 字 · r${w.revision}`
    }
    case 'chart':
      return `${w.labels.length} 项`
    case 'table':
      return `${Math.max(0, w.rows.length - 1)} 行`
    case 'slides':
      return `${w.pages.length} 页`
    case 'html':
      return 'HTML'
  }
}

export function GeneratingArtCard({
  title,
  error,
  compact = false,
}: {
  title?: string
  error?: string
  compact?: boolean
}) {
  if (error) {
    return (
      <div className={`ws-gen-stage is-error${compact ? ' is-compact' : ''}`}>
        <AlertCircle className="ws-gen-err-ico" />
        <p className="ws-gen-err-text">{error}</p>
      </div>
    )
  }
  return (
    <div className={`ws-gen-stage${compact ? ' is-compact' : ''}`} aria-label="正在生图">
      <div className="ws-gen-aurora" aria-hidden="true" />
      <div className="ws-gen-sweep" aria-hidden="true" />
      <div className="ws-gen-core">
        <span className="ws-gen-orb" aria-hidden="true">
          <i />
        </span>
        <strong className="ws-gen-label">正在生图</strong>
        {!compact && title && <span className="ws-gen-title">{title}</span>}
        <div className="ws-gen-bars" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      </div>
    </div>
  )
}

export const Face = memo(function Face({
  w,
  index = 0,
  big = false,
}: {
  w: Work
  index?: number
  big?: boolean
}) {
  switch (w.kind) {
    case 'document':
      return (
        <div className={`paper ${w.subtype ?? 'document'}`}>
          <small>
            {w.code} · {w.subtype === 'novel' ? '小说' : '文档'} · r{w.revision}
          </small>
          <h2>{w.title}</h2>
          {w.pages.slice(0, big ? w.pages.length : 2).map((p, i) => (
            <section key={i}>
              {p.title && <h3>{p.title}</h3>}
              <MarkdownView
                text={big ? p.body : p.body.slice(0, 260)}
                className={big ? 'paper-md-big' : 'paper-md-card'}
              />
            </section>
          ))}
        </div>
      )
    case 'image': {
      if (!big && w.images.length > 1) {
        return (
          <div className="visual-grid" data-count={Math.min(4, w.images.length)}>
            {w.images.slice(0, 4).map((slot, i) => (
              <div className="visual-cell" key={slot.id || i}>
                {slot.src ? (
                  <img alt={slot.label || w.title} src={slot.src} draggable={false} />
                ) : (
                  <GeneratingArtCard
                    compact
                    title={slot.label || w.title}
                    error={slot.error || (slot.status === 'error' ? '生成失败' : undefined)}
                  />
                )}
              </div>
            ))}
            {w.images.length > 4 && <em className="grid-more">+{w.images.length - 4}</em>}
          </div>
        )
      }
      const slot = w.images[index] ?? w.images[0]
      return (
        <div className="visual" key={slot?.id}>
          {slot?.src ? (
            <img alt={slot.label || w.title} src={slot.src} draggable={false} />
          ) : (
            <GeneratingArtCard
              title={slot?.label || w.title}
              error={slot?.error || (slot?.status === 'error' ? '图片生成失败' : undefined)}
            />
          )}
        </div>
      )
    }
    case 'slides': {
      const p = w.pages[index] || w.pages[0]
      return (
        <div className="slide" data-dark={index % 3 === 0} data-chart={!!p.chart}>
          <small>
            {String(index + 1).padStart(2, '0')} / {w.pages.length}
          </small>
          <h2>{p.title || w.title}</h2>
          {p.chart && (
            <img
              draggable={false}
              alt="本页图表"
              src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(chartSVG({ ...p.chart, title: p.title }))}
            />
          )}
          <p data-compact={p.body.length > 135}>{p.body}</p>
        </div>
      )
    }
    case 'table':
      return (
        <div className="data-grid">
          <table>
            <thead>
              <tr>
                {w.rows[0].slice(0, big ? 80 : 6).map((v, i) => (
                  <th key={i}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {w.rows.slice(1, big ? undefined : 7).map((r, i) => (
                <tr key={i}>
                  {r.slice(0, big ? 80 : 6).map((v, j) => (
                    <td key={j}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'chart':
      return (
        <img
          alt={w.title}
          draggable={false}
          src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(chartSVG(w))}
        />
      )
    case 'html':
      return (
        <iframe
          title={'网页预览 ' + w.title}
          sandbox=""
          referrerPolicy="no-referrer"
          tabIndex={big ? 0 : -1}
          srcDoc={htmlPage(w.html)}
        />
      )
  }
})

type ReaderProps = {
  work: Work
  close: () => void
  quote: () => void
  remove: () => void
  save: (mode?: 'txt' | 'md' | ExportImageFormat, imageIndex?: number) => void
  updateDocument: (title: string, pages: { title: string; body: string }[]) => void
  disabled: boolean
  initialEdit?: boolean
}

export function Reader({
  work: w,
  close,
  quote,
  remove,
  save,
  updateDocument,
  disabled,
  initialEdit = false,
}: ReaderProps) {
  const modal = useRef<HTMLDialogElement>(null)
  const [index, setIndex] = useState(0)
  const [editing, setEditing] = useState(initialEdit && w.kind === 'document')
  const [editTitle, setEditTitle] = useState(w.title)
  const [editBody, setEditBody] = useState(() =>
    w.kind === 'document'
      ? w.pages.map((p) => (p.title ? `## ${p.title}\n\n${p.body}` : p.body)).join('\n\n')
      : ''
  )
  const [editError, setEditError] = useState('')
  const [showPrompt, setShowPrompt] = useState(false)
  const [saveMenuOpen, setSaveMenuOpen] = useState(false)
  const saveMenuRef = useRef<HTMLDivElement>(null)
  const pagesToEditable = (pages: { title: string; body: string }[]) =>
    pages.map((p) => (p.title ? `## ${p.title}\n\n${p.body}` : p.body)).join('\n\n')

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

  const isDoc = w.kind === 'document'
  const isImage = w.kind === 'image'
  const isSlides = w.kind === 'slides'
  const length = isImage ? w.images.length : isSlides ? w.pages.length : 1
  const safeIndex = Math.min(index, Math.max(0, length - 1))
  const currentSlot = isImage ? w.images[safeIndex] : undefined
  const ready = !isImage || !!currentSlot?.src
  const Icon = icons[w.kind]

  const step = (n: number) => setIndex((i) => Math.min(length - 1, Math.max(0, i + n)))

  useEffect(() => {
    const el = modal.current!
    if (!el.open) el.showModal()
    return () => {
      if (el.open) el.close()
    }
  }, [])

  function commitDocEdit() {
    try {
      const nextTitle = clean(editTitle.trim() || w.title, 90, true)
      const nextPages = markdownToPages(editBody, nextTitle)
      updateDocument(nextTitle, nextPages)
      setEditError('')
      setEditing(false)
    } catch (e) {
      setEditError(e instanceof Error ? e.message : '文档内容校验未通过，请检查后重试。')
    }
  }

  return (
    <dialog
      ref={modal}
      aria-label={'查看 ' + w.title}
      className="work-reader"
      onCancel={close}
      onKeyDown={(e) => {
        if (editing) return
        if (e.key === 'ArrowRight') step(1)
        if (e.key === 'ArrowLeft') step(-1)
      }}
    >
      <button className="reader-x" aria-label="关闭预览" onClick={close}>
        <X />
      </button>

      {isDoc && editing ? (
        <div className="reader-editor">
          <div className="reader-editor-head">
            <span className="work-code">{w.code}</span>
            <input
              type="text"
              aria-label="文档标题"
              value={editTitle}
              maxLength={90}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="输入文档标题…"
            />
            <small>{editBody.length} 字 · r{w.revision}</small>
          </div>
          <textarea
            aria-label="文档正文编辑"
            value={editBody}
            onChange={(e) => setEditBody(e.target.value)}
            placeholder="直接编写 Markdown 或正文内容，用 ## 分隔章节…"
          />
        </div>
      ) : (
        <div className={'reader-body ' + w.kind}>
          <Face w={w} index={safeIndex} big />
          {isImage && currentSlot && (currentSlot.meta || currentSlot.prompt) && (
            <div className="reader-meta">
              <div className="reader-meta-row">
                <span className="work-code">{w.code}</span>
                {currentSlot.label && length > 1 && <strong>{currentSlot.label}</strong>}
                {currentSlot.meta?.model && <small>{currentSlot.meta.model}</small>}
                {currentSlot.meta?.size && <small>{currentSlot.meta.size}</small>}
                {currentSlot.meta?.quality && <small>画质 {currentSlot.meta.quality}</small>}
                {currentSlot.meta?.complexity && <small>复杂度 {currentSlot.meta.complexity}</small>}
                {currentSlot.prompt && (
                  <button
                    type="button"
                    className="meta-toggle"
                    onClick={() => setShowPrompt((v) => !v)}
                  >
                    {showPrompt ? '收起提示词' : '查看提示词'}
                  </button>
                )}
              </div>
              {showPrompt && currentSlot.prompt && <p className="reader-prompt">{currentSlot.prompt}</p>}
            </div>
          )}
        </div>
      )}

      <footer>
        <span title={w.title}>
          <Icon />
          <em className="work-code">{w.code}</em>
          {w.title}
        </span>

        {length > 1 && !editing && (
          <div className="page-control">
            <button aria-label="上一项" onClick={() => step(-1)} disabled={!safeIndex}>
              <ArrowLeft />
            </button>
            <small>
              {safeIndex + 1} / {length}
            </small>
            <button aria-label="下一项" onClick={() => step(1)} disabled={safeIndex === length - 1}>
              <ArrowRight />
            </button>
          </div>
        )}

        <button title="移除作品" aria-label="移除作品" onClick={remove} disabled={disabled}>
          <Trash2 />
        </button>

        {isDoc && (
          editing ? (
            <>
            {editError && <small role="alert" style={{ color: '#f2b8b5', marginRight: 'auto' }}>{editError}</small>}
            <button type="button" onClick={() => { setEditError(''); setEditing(false) }}>
                <Eye />
                取消编辑
              </button>
              <button type="button" className="film-primary" onClick={commitDocEdit}>
                <Check />
                保存修改
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label="编辑文档"
              disabled={disabled}
              onClick={() => {
                setEditTitle(w.title)
                setEditBody(pagesToEditable(w.pages))
                setEditError('')
                setEditing(true)
              }}
            >
              <Pencil />
              编辑
            </button>
          )
        )}

        {!editing && (
          <>
            <button aria-label="引用这件作品" onClick={quote} disabled={disabled}>
              <AtSign />
              {isImage ? '引用改图' : '引用'}
            </button>
            {isDoc ? (
              <div className="ws-save-as" ref={saveMenuRef}>
                <button
                  type="button"
                  className="film-primary"
                  disabled={disabled}
                  aria-label="另存为"
                  aria-expanded={saveMenuOpen}
                  onClick={() => setSaveMenuOpen((v) => !v)}
                >
                  <Download />
                  <span>另存为</span>
                  <ChevronUp className={saveMenuOpen ? 'open' : undefined} />
                </button>
                {saveMenuOpen && (
                  <div className="ws-save-pop" role="menu" aria-label="选择导出格式">
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="导出 MD"
                      onClick={() => {
                        setSaveMenuOpen(false)
                        save('md')
                      }}
                    >
                      Markdown (.md)
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="导出 TXT"
                      onClick={() => {
                        setSaveMenuOpen(false)
                        save('txt')
                      }}
                    >
                      纯文本 (.txt)
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="导出 DOCX"
                      onClick={() => {
                        setSaveMenuOpen(false)
                        save(undefined, safeIndex)
                      }}
                    >
                      Word 文档 (.docx)
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                className="film-primary"
                disabled={!ready || disabled}
                onClick={() => save(undefined, safeIndex)}
                aria-label={'导出 ' + extensions[w.kind].toUpperCase()}
              >
                <Download />
                另存为 {extensions[w.kind].toUpperCase()}
              </button>
            )}
          </>
        )}
      </footer>
    </dialog>
  )
}
