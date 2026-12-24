import {
  Cable,
  Check,
  ChevronRight,
  Globe,
  ScanEye,
  ImagePlus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react'
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type CSSProperties,
} from 'react'

import './model-picker.css'
import { multiplier } from './messages'
import { Options, type Parameters } from './options'
import { Dialog } from './panels'
import { formatContextTokens } from './provider-pool'
import {
  modelID,
  same,
  searchModels,
  type Kind,
  type Model,
} from './session'

interface PickerProps extends Parameters {
  kind: Kind
  models: Model[]
  selected?: Model
  close: () => void
  refresh: () => void
  loading: boolean
  favorites: string[]
  favorite: (ids: string[]) => void
  withPicture?: boolean
  focusGroup: boolean
  failure: string
  onManageProviders?: () => void
}
const pageSize = 60
const groupKey = (m: Model) => JSON.stringify([m.group, m.external ? m.providerId || true : false])
function rate(m: Model) {
  if (m.external) return '直连'
  return multiplier(m.multiplier) || '自动'
}
function instructions(m: Model) {
  const c = m.capabilities
  return [
    m.name,
    m.group,
    rate(m),
    c?.search ? '联网搜索' : '',
    c?.vision ? '识图' : '',
    c?.edit ? '改图' : '',
  ]
    .filter(Boolean)
    .join('　')
}

export function Picker({
  kind,
  models,
  selected,
  apply,
  settings,
  desktopContext,
  close,
  refresh,
  loading,
  favorites,
  favorite,
  withPicture: _withPicture,
  focusGroup,
  failure,
  onManageProviders,
}: PickerProps) {
  const [detail, inspect] = useState<Model>()
  const [active, setGroup] = useState<string | null | undefined>(
    selected && groupKey(selected)
  )
  const [query, search] = useState('')
  const [cursor, point] = useState(-1)
  const [limit, showMore] = useState(pageSize)
  const root = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const backTo = useRef<
    | {
        i: number
        fromSearch: boolean
        left: number
        top: number
        groupTop: number
      }
    | undefined
  >(undefined)
  const groups = useMemo(() => {
    const map = new Map<string, Model[]>()
    for (const m of models) {
      const key = groupKey(m)
      const group = map.get(key)
      if (group) group.push(m)
      else map.set(key, [m])
    }
    const compareGroups = new Intl.Collator('zh-CN', {numeric: true, sensitivity: 'base'})
    const compareModels = new Intl.Collator('en', {numeric: true, sensitivity: 'base'})
    for (const list of map.values()) list.sort((a,b) => compareModels.compare(b.name,a.name))
    return new Map([...map].sort(([, aa], [, bb]) =>
      Number(!!aa[0].external) - Number(!!bb[0].external) ||
      compareGroups.compare(aa[0].group, bb[0].group)))
  }, [models])
  const officialGroups = useMemo(
    () => [...groups].filter(([, items]) => !items[0]?.external),
    [groups]
  )
  const customGroups = useMemo(
    () => [...groups].filter(([, items]) => !!items[0]?.external),
    [groups]
  )
  const ordered = useMemo(() => [...groups.values()].flat(), [groups])
  const stars = useMemo(() => new Set(favorites), [favorites])
  const saved = useMemo(
    () => ordered.filter((m) => stars.has(modelID(kind, m))),
    [ordered, stars, kind]
  )
  const group =
    active === null || (active && groups.has(active))
      ? active
      : groups.keys().next().value
  const searching = query.trim().length > 0
  const rows = useMemo(() => {
    if (searching) return searchModels(ordered, query)
    const matches = group === null ? saved : (groups.get(group ?? '') ?? [])
    if (matches.length <= pageSize) return matches
    const i = matches.findIndex((m) => same(m, selected))
    if (i < pageSize) return matches
    return [matches[i], ...matches.slice(0, i), ...matches.slice(i + 1)]
  }, [searching, query, ordered, group, saved, selected, groups])
  // Keep the group controls steady while moving between short and long lists.
  const dimensions = useMemo(() => {
    let largest = Math.min(saved.length, 7)
    for (const list of groups.values()) {
      largest = Math.max(largest, Math.min(list.length, 7))
      if (largest === 7) break
    }
    return {
      '--menu-h': `${Math.max(186, 48 + groups.size * 66, 44 + largest * 46)}px`,
      '--small-h': `${88 + Math.max(2, largest) * 47}px`,
    } as CSSProperties
  }, [groups, saved.length])
  const position = cursor >= rows.length ? -1 : cursor
  const title = kind === 'chat' ? '对话' : '生图'
  const heading = `${title}模型`
  const pageTitle = detail ? `${title}设置` : heading
  const currentGroup = group ? groups.get(group)?.[0] : undefined
  function reset(text: string) {
    search(text)
    point(text.trim() ? 0 : -1)
    showMore(pageSize)
    root.current?.querySelector('.results')?.scrollTo(0, 0)
  }
  function selectGroup(next: string | null) {
    setGroup(next)
    reset('')
  }
  function choose(model: Model, i: number) {
    if (loading) return
    if (kind === 'image') {
      apply({ settings: { image: model } })
      return
    }
    const nav = root.current?.querySelector('.groups')
    backTo.current = {
      i,
      fromSearch: document.activeElement === field.current,
      left: nav?.scrollLeft ?? 0,
      groupTop: nav?.scrollTop ?? 0,
      top: root.current?.querySelector('.results')?.scrollTop ?? 0,
    }
    inspect(model)
  }
  useLayoutEffect(() => {
    const container = root.current
    if (detail) {
      container
        ?.querySelector<HTMLButtonElement>('.setting-back')
        ?.focus({ preventScroll: true })
      return
    }
    const nav = container?.querySelector('.groups')
    const results = container?.querySelector('.results')
    const remembered = backTo.current
    if (remembered) {
      nav?.scrollTo(remembered.left, remembered.groupTop)
      results?.scrollTo(0, remembered.top)
      const item =
        results?.querySelectorAll<HTMLButtonElement>('.choice')[remembered.i]
      const target = remembered.fromSearch ? field.current : item
      target?.focus({ preventScroll: true })
      backTo.current = undefined
      return
    }
    const chosen = nav?.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    chosen?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    results
      ?.querySelector('.choice[aria-pressed=true]')
      ?.scrollIntoView({ block: 'nearest' })
    if (focusGroup) chosen?.focus({ preventScroll: true })
    else if (matchMedia('(pointer:fine)').matches) {
      field.current?.focus({ preventScroll: true })
    }
  }, [detail, focusGroup])
  useLayoutEffect(() => {
    if (position >= 0) {
      root.current
        ?.querySelector('.target')
        ?.scrollIntoView({ block: 'nearest' })
    }
  }, [position])
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      loading
    ) {
      return
    }
    const el = e.target
    if (!(el instanceof HTMLElement)) return
    const onField = el === field.current
    if (onField && e.key === 'Enter' && position >= 0) {
      e.preventDefault()
      choose(rows[position], position)
      return
    }
    if (onField && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      if (!rows.length) return
      e.preventDefault()
      const i =
        e.key === 'ArrowDown'
          ? Math.min(rows.length - 1, position + 1)
          : Math.max(0, position - 1)
      if (i >= limit) showMore(i + pageSize)
      point(i)
      return
    }
    if (!el.matches('.choice,.groups button')) return
    const onGroup = !!el.closest('.groups')
    const narrow = matchMedia('(max-width: 620px)').matches
    const items = [
      ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
        onGroup ? '.groups button' : '.choice'
      ),
    ]
    const index = items.indexOf(el as HTMLButtonElement)
    const axis = onGroup && narrow
    const prev = axis ? 'ArrowLeft' : 'ArrowUp'
    const next = axis ? 'ArrowRight' : 'ArrowDown'
    const delta = e.key === next ? 1 : -1
    if (e.key === prev || e.key === next) {
      e.preventDefault()
      const node = items[index + delta]
      if (node) {
        if (onGroup) node.click()
        node.focus()
      } else if (delta === -1) field.current?.focus()
      else if (!onGroup) {
        e.currentTarget.querySelector<HTMLButtonElement>('.more')?.focus()
      }
      return
    }
    if (onGroup && e.key === (narrow ? 'ArrowDown' : 'ArrowRight')) {
      e.preventDefault()
      e.currentTarget.querySelector<HTMLButtonElement>('.choice')?.focus()
    } else if (!onGroup && e.key === 'ArrowLeft') {
      e.preventDefault()
      const target = e.currentTarget.querySelector<HTMLButtonElement>(
        '.groups [aria-pressed=true]'
      )
      ;(target ?? field.current)?.focus()
    }
  }
  const refreshButton = (
    <button
      type='button'
      className='icon refresh-models'
      title='刷新列表'
      aria-label='刷新列表'
      aria-busy={loading}
      onClick={refresh}
      disabled={loading}
    >
      <RefreshCw />
    </button>
  )
  return (
    <Dialog
      anchor={kind}
      title={pageTitle}
      close={close}
      actions={!detail && refreshButton}
    >
      <div className="model-body" data-step={detail ? 'options' : 'catalog'} data-kind={kind} ref={root} onKeyDown={navigate}>
        {detail ? (
          <Options
            model={detail}
            settings={settings}
            desktopContext={desktopContext}
            apply={apply}
            back={() => inspect(undefined)}
          />
        ) : (
          <>
            <div className='find model-find'>
              <Search />
              <input
                ref={field}
                type='text'
                role='searchbox'
                inputMode='search'
                maxLength={128}
                autoComplete='off'
                spellCheck={false}
                placeholder='搜索分组或模型'
                aria-label='搜索分组或模型'
                value={query}
                onChange={(e) => reset(e.target.value)}
              />
              {query && (
                <button
                  className='icon clear-search'
                  type='button'
                  aria-label='清空搜索'
                  onClick={() => {
                    reset('')
                    field.current?.focus()
                  }}
                >
                  <X />
                </button>
              )}
            </div>
            {failure && <p role='alert'>{failure}</p>}
            {!groups.size && !failure && (
              <p className='picker-empty' role='status'>
                {loading ? '正在读取模型…' : `当前没有可用的${title}模型。`}
              </p>
            )}
            {!!groups.size && (
              <div
                className={searching ? 'catalog searching' : 'catalog'}
                style={dimensions}
                aria-busy={loading}
              >
                {!searching && (
                  <div className='groups' role='group' aria-label='分组'>
                    <button
                      type='button'
                      className='favorites'
                      aria-pressed={group === null}
                      onClick={() => selectGroup(null)}
                    >
                      <Star />
                      <span>收藏</span>
                      <small>{saved.length}</small>
                    </button>
                    {officialGroups.length > 0 && (
                      <div className='group-section-label'>Aieyra API</div>
                    )}
                    {officialGroups.map(([key, items]) => (
                      <button
                        type='button'
                        key={key}
                        aria-pressed={group === key}
                        onClick={() => selectGroup(key)}
                        title={items[0].description || items[0].group}
                      >
                        <span className='group-intro'>
                          <b>{items[0].group}</b>
                          <em>{rate(items[0])}</em>
                          <small>
                            {items[0].description || `${items.length} 个模型`}
                          </small>
                        </span>
                      </button>
                    ))}
                    {(customGroups.length > 0 || onManageProviders) && (
                      <div className='group-section-label'>自定义模型池</div>
                    )}
                    {customGroups.map(([key, items]) => (
                      <button
                        type='button'
                        key={key}
                        data-custom='true'
                        aria-pressed={group === key}
                        onClick={() => selectGroup(key)}
                        title={items[0].description || items[0].group}
                      >
                        <span className='group-intro'>
                          <b>{items[0].group}</b>
                          <em className='custom-tag'>直连</em>
                          <small>
                            {items[0].providerHost || items[0].description} · {items.length} 个
                          </small>
                        </span>
                      </button>
                    ))}
                    {onManageProviders && (
                      <button
                        type='button'
                        className='manage-pool-btn'
                        onClick={onManageProviders}
                      >
                        <Cable />
                        <span>管理自定义模型池</span>
                      </button>
                    )}
                  </div>
                )}
                <div
                  className='results'
                  key={searching ? 'query' : group ?? 'favorites'}
                >
                  <div className='result-head'>
                    <span>{searching ? '搜索结果' : currentGroup?.group ?? '收藏'}</span>
                    <small aria-live='polite'>{rows.length}</small>
                    {currentGroup && !searching && (
                      <span className='group-note'>
                        {currentGroup.description}
                      </span>
                    )}
                  </div>
                  {rows.slice(0, limit).map((m, i) => {
                    const id = modelID(kind, m)
                    const starred = stars.has(id)
                    const activeModel = same(selected, m)
                    const hint = instructions(m)
                    const starText = starred ? '取消收藏' : '收藏'
                    return (
                      <div
                        key={id}
                        className={position === i ? 'result target' : 'result'}
                      >
                        <button
                          type='button'
                          className='choice'
                          title={hint}
                          aria-description={hint}
                          aria-pressed={activeModel}
                          disabled={loading}
                          onClick={() => choose(m, i)}
                        >
                          <span>
                            <b dir='auto'>{m.name}</b>
                            {(searching || group === null || m.external) && (
                              <small>
                                {searching || group === null
                                  ? `${m.external ? '自定义 · ' : 'Aieyra · '}${m.group}　${rate(m)}`
                                  : [
                                      m.contextWindow ? formatContextTokens(m.contextWindow) : '',
                                      kind === 'image' && m.poolKind === 'image' ? '生图' : '',
                                      m.capabilities?.efforts?.length ? '可调推理' : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                              </small>
                            )}
                          </span>
                          <i className='capabilities' aria-hidden='true'>
                            {m.capabilities?.vision && <ScanEye />}
                            {m.capabilities?.search && <Globe />}
                            {m.capabilities?.edit && <ImagePlus />}
                          </i>
                          {activeModel && <Check />}
                          {!activeModel && kind === 'chat' && <ChevronRight />}
                        </button>
                        <button
                          type='button'
                          className='star'
                          aria-label={[starText, m.group, m.name].join(' ')}
                          title={starText}
                          aria-pressed={starred}
                          onClick={() =>
                            favorite(
                              starred
                                ? favorites.filter((f) => f !== id)
                                : [...favorites, id]
                            )
                          }
                        >
                          <Star />
                        </button>
                      </div>
                    )
                  })}
                  {!rows.length && (
                    <p className='picker-empty' role='status'>
                      {searching ? '未找到模型' : '暂无收藏'}
                    </p>
                  )}
                  {limit < rows.length && (
                    <button
                      type='button'
                      className='more'
                      onClick={() => showMore(limit + pageSize)}
                    >
                      显示更多
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
