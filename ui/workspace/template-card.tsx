import { AtSign, BookUser, MapPin, Pencil, Bookmark } from 'lucide-react'
import type { MouseEvent, PointerEvent } from 'react'
import type { PromptTemplate, Work } from '../works'
import { TEMPLATE_CARD_H, TEMPLATE_CARD_W } from './canvas-layout'

export function TemplateCard({
  template,
  works,
  selected,
  busy,
  onPointerDown,
  onContextMenu,
  onEdit,
  onQuote,
}: {
  template: PromptTemplate
  works: Work[]
  selected: boolean
  busy: boolean
  onPointerDown: (e: PointerEvent) => void
  onContextMenu: (e: MouseEvent) => void
  onEdit: () => void
  onQuote: () => void
}) {
  const sampleThumbs =
    template.samples && template.samples.length > 0
      ? template.samples.map((s, i) => ({ id: s.id || String(i), title: s.title || template.name, src: s.src }))
      : template.refWorkIds
          .map((id) => works.find((w) => w.id === id))
          .filter((w): w is Extract<Work, { kind: 'image' }> => !!w && w.kind === 'image')
          .map((w) => ({
            id: w.id,
            title: w.title,
            src: w.images.find((s) => s.src)?.src,
          }))
          .filter((x): x is { id: string; title: string; src: string } => !!x.src)

  const cat = template.category ?? 'character'
  const CatIcon = cat === 'scene' ? MapPin : cat === 'template' ? Bookmark : BookUser
  const x = template.x ?? 0
  const y = template.y ?? 0

  return (
    <article
      data-kind="template"
      data-code={template.code}
      data-selected={selected}
      className="work-card template-card"
      style={{ left: x, top: y, width: TEMPLATE_CARD_W, height: TEMPLATE_CARD_H }}
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        className="work-face template-face"
        aria-label={`编辑 ${template.name}`}
        onPointerDown={onPointerDown}
        onClick={(e) => {
          if (!e.detail && !busy) onEdit()
        }}
      >
        <div className="template-head">
          <span className="template-badge">
            <CatIcon />
            {template.code}
          </span>
          <small>
            {cat === 'scene' ? '场景卡' : cat === 'template' ? '模板' : '角色卡'}
            {sampleThumbs.length > 0 ? ` · ${sampleThumbs.length} 图` : ''}
          </small>
        </div>
        {sampleThumbs.length > 0 && (
          <div className="template-refs">
            {sampleThumbs.slice(0, 4).map((ref) => (
              <img key={ref.id} src={ref.src} alt={ref.title} />
            ))}
          </div>
        )}
        <p className="template-prompt">{template.prompt}</p>
      </button>
      <footer onPointerDown={onPointerDown}>
        <CatIcon />
        <strong>{template.name}</strong>
        <button
          type="button"
          aria-label={`编辑 ${template.name}`}
          title="编辑"
          disabled={busy}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onEdit}
        >
          <Pencil />
        </button>
        <button
          type="button"
          aria-label={`引用 ${template.name}`}
          title="引用到对话"
          disabled={busy}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onQuote}
        >
          <AtSign />
        </button>
      </footer>
    </article>
  )
}
