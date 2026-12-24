import {
  AtSign,
  BookUser,
  Check,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArchiveCategory, ArchiveSample, PromptTemplate, Work } from '../works'

const CATEGORY_LABELS: Record<ArchiveCategory, string> = {
  character: '角色库',
  scene: '场景库',
  template: '模板',
}

export type ArchiveInitial = {
  id?: string
  name?: string
  prompt?: string
  category?: ArchiveCategory
  folder?: string
  samples?: ArchiveSample[]
  refWorkIds?: string[]
  x?: number
  y?: number
  createNew?: boolean
}

export function ArchiveLibraryDialog({
  templates,
  folders,
  works,
  initial,
  onClose,
  onSave,
  onDelete,
  onDeployToCanvas,
  onUseTemplate,
  onAddFolder,
  onDeleteFolder,
}: {
  templates: PromptTemplate[]
  folders: string[]
  works: Work[]
  initial?: ArchiveInitial
  onClose: () => void
  onSave: (input: {
    id?: string
    name: string
    prompt: string
    category: ArchiveCategory
    folder?: string
    samples: ArchiveSample[]
    rules?: string
    refWorkIds: string[]
    placeOnCanvas?: boolean
  }) => void
  onDelete: (id: string) => void
  onDeployToCanvas: (tpl: PromptTemplate) => void
  onUseTemplate: (tpl: PromptTemplate) => void
  onAddFolder: (name: string) => void
  onDeleteFolder: (name: string) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const imageWorks = useMemo(
    () => works.filter((w): w is Extract<Work, { kind: 'image' }> => w.kind === 'image' && w.images.some((s) => s.src)),
    [works]
  )

  const [catFilter, setCatFilter] = useState<'all' | ArchiveCategory>(initial?.category ?? 'all')
  const [folderFilter, setFolderFilter] = useState<string>('')
  const [query, setQuery] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [folderDraft, setFolderDraft] = useState('')

  const existingInit = initial?.id ? templates.find((t) => t.id === initial.id) : undefined
  const [mode, setMode] = useState<'browse' | 'edit'>(
    initial?.createNew || initial?.id || initial?.samples?.length || initial?.name ? 'edit' : 'browse'
  )
  const [editingId, setEditingId] = useState<string | undefined>(existingInit?.id ?? initial?.id)
  const [name, setName] = useState(existingInit?.name ?? initial?.name ?? '')
  const [category, setCategory] = useState<ArchiveCategory>(existingInit?.category ?? initial?.category ?? 'character')
  const [folder, setFolder] = useState(existingInit?.folder ?? initial?.folder ?? '')
  const [prompt, setPrompt] = useState(existingInit?.prompt ?? initial?.prompt ?? '')
  const [rules, setRules] = useState(existingInit?.rules ?? '')
  const [refWorkIds, setRefWorkIds] = useState<string[]>(existingInit?.refWorkIds ?? initial?.refWorkIds ?? [])
  const [samples, setSamples] = useState<ArchiveSample[]>(() => {
    if (existingInit?.samples?.length) return existingInit.samples
    if (initial?.samples?.length) return initial.samples
    return (initial?.refWorkIds ?? []).flatMap((id) => {
      const w = works.find((x) => x.id === id)
      if (!w || w.kind !== 'image') return []
      const s = w.images.find((x) => x.src)
      return s
        ? [{ id: s.id, src: s.src, title: w.title, prompt: s.prompt || '', width: s.width, height: s.height }]
        : []
    })
  })
  const [error, setError] = useState('')

  useEffect(() => {
    const el = dialogRef.current
    if (el && !el.open) el.showModal()
    return () => {
      if (el?.open) el.close()
    }
  }, [])

  const openEditor = (tpl?: PromptTemplate, defaultCategory: ArchiveCategory = 'character') => {
    setError('')
    setMode('edit')
    if (!tpl) {
      setEditingId(undefined)
      setName('')
      setCategory(defaultCategory)
      setFolder(folderFilter)
      setPrompt('')
      setRules('')
      setRefWorkIds([])
      setSamples([])
      return
    }
    setEditingId(tpl.id)
    setName(tpl.name)
    setCategory(tpl.category ?? 'character')
    setFolder(tpl.folder ?? '')
    setPrompt(tpl.prompt)
    setRules(tpl.rules ?? '')
    setRefWorkIds(tpl.refWorkIds)
    const resolvedSamples =
      tpl.samples && tpl.samples.length > 0
        ? tpl.samples
        : tpl.refWorkIds.flatMap((id) => {
            const w = works.find((x) => x.id === id)
            if (!w || w.kind !== 'image') return []
            const s = w.images.find((x) => x.src)
            return s
              ? [{ id: s.id, src: s.src, title: w.title, prompt: s.prompt || '', width: s.width, height: s.height }]
              : []
          })
    setSamples(resolvedSamples)
  }

  const toggleCanvasWorkSample = (w: Extract<Work, { kind: 'image' }>) => {
    const slot = w.images.find((s) => s.src)
    if (!slot) return
    const exists = refWorkIds.includes(w.id) || samples.some((s) => s.id === slot.id)
    if (exists) {
      setRefWorkIds((cur) => cur.filter((id) => id !== w.id))
      setSamples((cur) => cur.filter((s) => s.id !== slot.id))
    } else if (samples.length < 12) {
      setRefWorkIds((cur) => [...new Set([...cur, w.id])])
      setSamples((cur) => [
        ...cur,
        { id: slot.id, src: slot.src, title: w.title, prompt: slot.prompt || '', width: slot.width, height: slot.height },
      ])
    }
  }

  const updateSamplePrompt = (sampleId: string, nextPrompt: string) => {
    setSamples((cur) => cur.map((s) => (s.id === sampleId ? { ...s, prompt: nextPrompt } : s)))
  }

  const removeSample = (sampleId: string) => {
    setSamples((cur) => cur.filter((s) => s.id !== sampleId))
  }

  const missingPromptsCount = samples.filter((s) => !s.prompt.trim()).length

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return templates.filter((t) => {
      const cat = t.category ?? 'character'
      if (catFilter !== 'all' && cat !== catFilter) return false
      if (folderFilter && (t.folder || '') !== folderFilter) return false
      if (q && !`${t.code} ${t.name} ${t.prompt} ${t.folder || ''}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [templates, catFilter, folderFilter, query])

  const submit = (placeOnCanvas = false) => {
    const cleanName = name.trim()
    const cleanPrompt = prompt.trim()
    const hasAnySamplePrompt = samples.some((s) => s.prompt.trim())
    if (!cleanName) {
      setError('请填写名称。')
      return
    }
    if (!cleanPrompt && !hasAnySamplePrompt) {
      setError('图片暂无自动识别到的提示词，请手动补齐提示词后再保存。')
      return
    }
    try {
      onSave({
        id: editingId,
        name: cleanName,
        prompt: cleanPrompt || samples.map((s) => s.prompt.trim()).filter(Boolean).join('\n\n'),
        category,
        folder: folder.trim() || undefined,
        samples,
        rules: rules.trim() || undefined,
        refWorkIds,
        placeOnCanvas,
      })
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败。')
    }
  }

  const activeTemplate = editingId ? templates.find((t) => t.id === editingId) : undefined

  return (
    <dialog ref={dialogRef} className="ws-modal ws-archive-modal" aria-label="角色库与档案库" onCancel={onClose}>
      <header className="ws-archive-head">
        <div className="ws-archive-brand">
          <BookUser />
          <h2>角色库</h2>
        </div>
        <div className="ws-archive-cats" role="tablist" aria-label="档案分类">
          {(
            [
              ['all', '全部'],
              ['character', '角色库'],
              ['scene', '场景库'],
              ['template', '模板'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={catFilter === key}
              className={catFilter === key ? 'active' : ''}
              onClick={() => {
                setCatFilter(key)
                setMode('browse')
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="ws-archive-search">
          <Search />
          <input
            type="search"
            aria-label="搜索档案"
            placeholder="搜索角色或提示词…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button type="button" className="ws-archive-close" aria-label="关闭" onClick={onClose}>
          <X />
        </button>
      </header>

      <div className="ws-archive-body">
        {/* Left Folder Sidebar */}
        <aside className="ws-archive-folders" aria-label="档案文件夹">
          <button
            type="button"
            className="ws-archive-new-btn"
            onClick={() => openEditor(undefined, catFilter === 'scene' ? 'scene' : 'character')}
          >
            <Plus />
            <span>新建角色卡</span>
          </button>

          <button
            type="button"
            className={!folderFilter ? 'active' : ''}
            onClick={() => {
              setFolderFilter('')
              setMode('browse')
            }}
          >
            <Layers />
            <span>全部档案</span>
            <small>{templates.length}</small>
          </button>

          <div className="ws-folder-section-head">
            <small>文件夹</small>
            <button
              type="button"
              aria-label="新建文件夹"
              title="新建文件夹"
              onClick={() => {
                setCreatingFolder(true)
                setFolderDraft('')
              }}
            >
              <FolderPlus />
            </button>
          </div>

          {creatingFolder && (
            <form
              className="ws-folder-form"
              onSubmit={(e) => {
                e.preventDefault()
                const f = folderDraft.trim()
                if (f) {
                  onAddFolder(f)
                  setFolderFilter(f)
                }
                setCreatingFolder(false)
              }}
            >
              <input
                autoFocus
                maxLength={48}
                placeholder="文件夹名…"
                value={folderDraft}
                onChange={(e) => setFolderDraft(e.target.value)}
              />
              <button type="submit" aria-label="确认创建文件夹">
                <Check />
              </button>
              <button type="button" aria-label="取消" onClick={() => setCreatingFolder(false)}>
                <X />
              </button>
            </form>
          )}

          {folders.map((fname) => {
            const count = templates.filter((t) => t.folder === fname).length
            return (
              <div key={fname} className={`ws-folder-row${folderFilter === fname ? ' active' : ''}`}>
                <button
                  type="button"
                  onClick={() => {
                    setFolderFilter(fname)
                    setMode('browse')
                  }}
                >
                  <Folder />
                  <span>{fname}</span>
                  <small>{count}</small>
                </button>
                <button
                  type="button"
                  className="ws-folder-del"
                  aria-label={`删除文件夹 ${fname}`}
                  title="删除文件夹"
                  onClick={() => {
                    if (folderFilter === fname) setFolderFilter('')
                    onDeleteFolder(fname)
                  }}
                >
                  <X />
                </button>
              </div>
            )
          })}
        </aside>

        {/* Main Content: Browse Grid OR Edit Card */}
        {mode === 'browse' ? (
          <div className="ws-archive-grid-wrap">
            {filtered.length === 0 ? (
              <div className="ws-archive-empty">
                <BookUser />
                <p>暂无存档</p>
                <button type="button" className="film-primary" onClick={() => openEditor(undefined)}>
                  <Plus />
                  新建角色卡
                </button>
              </div>
            ) : (
              <div className="ws-archive-grid">
                {filtered.map((tpl) => {
                  const thumbs =
                    tpl.samples && tpl.samples.length > 0
                      ? tpl.samples.map((s) => s.src)
                      : tpl.refWorkIds
                          .map((id) => works.find((w) => w.id === id))
                          .filter((w): w is Extract<Work, { kind: 'image' }> => !!w && w.kind === 'image')
                          .map((w) => w.images.find((s) => s.src)?.src)
                          .filter((s): s is string => !!s)
                  const cat = tpl.category ?? 'character'
                  return (
                    <article key={tpl.id} className="ws-archive-card">
                      <button
                        type="button"
                        className="ws-archive-cover"
                        aria-label={`编辑 ${tpl.name}`}
                        onClick={() => openEditor(tpl)}
                      >
                        {thumbs.length > 0 ? (
                          <div className="ws-archive-mosaic" data-n={Math.min(4, thumbs.length)}>
                            {thumbs.slice(0, 4).map((src, i) => (
                              <img key={i} src={src} alt={tpl.name} />
                            ))}
                          </div>
                        ) : (
                          <div className="ws-archive-cover-empty">
                            {cat === 'scene' ? <MapPin /> : <BookUser />}
                          </div>
                        )}
                        <span className="ws-archive-cat-pill">{CATEGORY_LABELS[cat]}</span>
                        {thumbs.length > 1 && <em className="ws-archive-count">{thumbs.length} 图</em>}
                      </button>
                      <div className="ws-archive-card-body">
                        <div className="ws-archive-card-title">
                          <span className="work-code">{tpl.code}</span>
                          <strong title={tpl.name}>{tpl.name}</strong>
                        </div>
                        <p>{tpl.prompt}</p>
                        <div className="ws-archive-card-actions">
                          <button
                            type="button"
                            className="film-primary"
                            onClick={() => {
                              onDeployToCanvas(tpl)
                              onClose()
                            }}
                          >
                            <Sparkles />
                            放入画布
                          </button>
                          <button
                            type="button"
                            title="引用到对话"
                            onClick={() => {
                              onUseTemplate(tpl)
                              onClose()
                            }}
                          >
                            <AtSign />
                          </button>
                          <button type="button" title="编辑" onClick={() => openEditor(tpl)}>
                            编辑
                          </button>
                          <button
                            type="button"
                            className="danger"
                            aria-label={`删除 ${tpl.name}`}
                            onClick={() => onDelete(tpl.id)}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="ws-archive-editor">
            <div className="ws-archive-editor-head">
              <strong>{editingId ? '编辑档案卡' : '新建档案卡'}</strong>
              <button type="button" onClick={() => setMode('browse')}>
                返回列表
              </button>
            </div>

            <div className="ws-archive-row-3">
              <label>
                <span>名称</span>
                <input
                  type="text"
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：银发机甲少女 / 雨夜霓虹街景"
                />
              </label>
              <label>
                <span>分类</span>
                <select value={category} onChange={(e) => setCategory(e.target.value as ArchiveCategory)}>
                  <option value="character">角色库</option>
                  <option value="scene">场景库</option>
                  <option value="template">提示词模板</option>
                </select>
              </label>
              <label>
                <span>文件夹</span>
                <select value={folder} onChange={(e) => setFolder(e.target.value)}>
                  <option value="">未分类</option>
                  {folders.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label>
              <span>
                核心提示词
                {!prompt.trim() && missingPromptsCount > 0 && (
                  <em className="ws-prompt-warn">（未检测到提示词，请手动补齐）</em>
                )}
              </span>
              <textarea
                rows={4}
                maxLength={16000}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="角色外貌特征、服装、画风或通用提示词…"
              />
            </label>

            {/* Multi-reference image samples with per-image original prompt preservation */}
            {samples.length > 0 && (
              <div className="ws-sample-list">
                <div className="ws-sample-head">
                  <span>已归档参考图（{samples.length} 张 · 保留各自原始提示词）</span>
                  {missingPromptsCount > 0 && (
                    <em className="ws-prompt-warn">{missingPromptsCount} 张待补齐提示词</em>
                  )}
                </div>
                <div className="ws-sample-items">
                  {samples.map((s, idx) => (
                    <div key={s.id} className={`ws-sample-item${!s.prompt.trim() ? ' missing' : ''}`}>
                      <img src={s.src} alt={s.title || `样本 ${idx + 1}`} />
                      <div className="ws-sample-fields">
                        <div className="ws-sample-title-row">
                          <strong>{s.title || `参考图 #${idx + 1}`}</strong>
                          {!s.prompt.trim() && <span className="ws-sample-miss-tag">待补齐</span>}
                          <button
                            type="button"
                            aria-label="移除该参考图"
                            onClick={() => removeSample(s.id)}
                          >
                            <X />
                          </button>
                        </div>
                        <textarea
                          rows={2}
                          maxLength={16000}
                          value={s.prompt}
                          placeholder="补齐这张参考图的提示词…"
                          onChange={(e) => updateSamplePrompt(s.id, e.target.value)}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Pick from existing canvas works */}
            {imageWorks.length > 0 && (
              <div className="ws-tpl-refs">
                <span>从当前画布选择参考图（最多 12 张，已选 {samples.length}/12）</span>
                <div className="ws-tpl-ref-grid">
                  {imageWorks.map((w) => {
                    const slot = w.images.find((s) => s.src)
                    const chosen = refWorkIds.includes(w.id) || (slot ? samples.some((s) => s.id === slot.id) : false)
                    return (
                      <button
                        key={w.id}
                        type="button"
                        className={chosen ? 'chosen' : ''}
                        onClick={() => toggleCanvasWorkSample(w)}
                        title={`${w.code} · ${w.title}`}
                      >
                        {slot?.src ? <img src={slot.src} alt={w.title} /> : <ImageIcon />}
                        <span>{w.code}</span>
                        {chosen && (
                          <em className="ws-tpl-check">
                            <Check />
                          </em>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <label>
              <span>约束 / 备注（可选）</span>
              <input
                type="text"
                maxLength={1000}
                value={rules}
                onChange={(e) => setRules(e.target.value)}
                placeholder="例如：保持发色、瞳色与服装结构一致"
              />
            </label>

            {error && (
              <p className="ws-tpl-err" role="alert">
                {error}
              </p>
            )}
          </div>
        )}
      </div>

      {mode === 'edit' && (
        <footer>
          {activeTemplate && (
            <>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  onDelete(activeTemplate.id)
                  setMode('browse')
                  setEditingId(undefined)
                }}
              >
                <Trash2 />
                删除
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeployToCanvas(activeTemplate)
                  onClose()
                }}
              >
                <Sparkles />
                放入画布
              </button>
              <button
                type="button"
                onClick={() => {
                  onUseTemplate(activeTemplate)
                  onClose()
                }}
              >
                <AtSign />
                引用到对话
              </button>
            </>
          )}
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" onClick={() => submit(false)}>
            <Check />
            保存到档案库
          </button>
          <button type="button" className="film-primary" onClick={() => submit(true)}>
            <Check />
            {editingId ? '保存修改' : '保存并放上画布'}
          </button>
        </footer>
      )}
    </dialog>
  )
}
