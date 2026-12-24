import { ArrowLeft, BookUser, ChevronRight, Folder, MapPin, Bookmark } from 'lucide-react'
import { icons } from '../artwork'
import { labels, workFeedback, type ImageContainer, type PromptTemplate, type Work } from '../works'
export { buildMentionOptions, type MentionOption } from './board-ops'
import type { MentionOption } from './board-ops'

export function MentionPopover({
  options,
  cursor,
  scopedContainer,
  onBackToRoot,
  onEnterContainer,
  onSelectContainer,
  onSelectTemplate,
  onSelectWork,
}: {
  options: MentionOption[]
  cursor: number
  scopedContainer?: ImageContainer
  hasAnyWorks?: boolean
  onBackToRoot: () => void
  onEnterContainer: (container: ImageContainer) => void
  onSelectContainer: (container: ImageContainer) => void
  onSelectTemplate: (template: PromptTemplate) => void
  onSelectWork: (work: Work) => void
}) {
  return (
    <div className="mentions" role="listbox" aria-label="引用">
      {scopedContainer && (
        <div className="mentions-crumb">
          <button type="button" onClick={onBackToRoot}>
            <ArrowLeft />
            <span>返回</span>
          </button>
          <small>
            {scopedContainer.code} · {scopedContainer.title}
          </small>
        </div>
      )}
      {options.length ? (
        options.map((opt, i) => {
          if (opt.kind === 'container') {
            return (
              <div className="mention-row-group" key={opt.container.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={cursor === i}
                  onClick={() => onEnterContainer(opt.container)}
                >
                  <Folder />
                  <span>
                    <em>{opt.container.code}</em> {opt.container.title}
                  </span>
                  <small>{opt.count} 张</small>
                  <ChevronRight className="mention-chev" />
                </button>
                <button
                  type="button"
                  className="mention-quote-all"
                  title="引用整组"
                  onClick={() => onSelectContainer(opt.container)}
                >
                  整组
                </button>
              </div>
            )
          }
          if (opt.kind === 'template') {
            const cat = opt.template.category ?? 'character'
            const CatIcon = cat === 'scene' ? MapPin : cat === 'template' ? Bookmark : BookUser
            const count = opt.template.samples?.length || opt.template.refWorkIds.length
            return (
              <button
                key={opt.template.id}
                type="button"
                role="option"
                aria-selected={cursor === i}
                onClick={() => onSelectTemplate(opt.template)}
              >
                <CatIcon />
                <span>
                  <em>{opt.template.code}</em> {opt.template.name}
                </span>
                <small>
                  {cat === 'scene' ? '场景' : cat === 'template' ? '模板' : '角色'}
                  {count ? ` · ${count}图` : ''}
                </small>
              </button>
            )
          }
          const Icon = icons[opt.work.kind]
          const thumb = opt.work.kind === 'image' ? opt.work.images.find((s) => s.src)?.src : undefined
          const fb = workFeedback(opt.work)
          return (
            <button
              key={opt.work.id}
              type="button"
              role="option"
              aria-selected={cursor === i}
              onClick={() => onSelectWork(opt.work)}
            >
              {thumb ? <img className="mention-thumb" src={thumb} alt="" /> : <Icon />}
              <span>
                <em>{opt.work.code}</em> {opt.work.title}
              </span>
              <small>{fb?.grade || labels[opt.work.kind]}</small>
            </button>
          )
        })
      ) : (
        <p className="mentions-empty">暂无可引用项</p>
      )}
    </div>
  )
}
