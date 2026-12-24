import { AtSign, FileText, ImageIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { type Attachment, reference } from './attachments'
import { fromTurn, itemText } from './materials'
import { safePicture } from './generate'
import { threadReferences, type Entry, type Thread } from './session'

export function Mentions({
  thread,
  history,
  read,
  query,
  dismiss,
  select,
  fail,
}: {
  thread: Thread
  history: Entry[]
  query: string
  read: (id: string) => Promise<Thread | undefined>
  dismiss: () => void
  select: (file: Attachment) => void
  fail: (reason: string) => void
}) {
  const list = useMemo(() => {
    const rows = threadReferences(thread).map((item) => ({
      ...item,
      thread: thread.id,
      from: '本次对话',
    }))
    for (const entry of history) {
      if (entry.id !== thread.id && entry.refs) {
        for (const item of entry.refs) {
          rows.push({ ...item, thread: entry.id, from: entry.title })
        }
      }
      if (rows.length >= 320) break
    }
    return rows
      .filter((r) =>
        `${r.code || ''} ${r.label} ${r.from}`
          .toLowerCase()
          .includes(query.toLowerCase())
      )
      .slice(0, 80)
  }, [thread, history, query])
  const [hover, point] = useState(0)
  const real = Math.min(hover, list.length - 1)
  const target = list[real]
  const [preview, show] = useState<{ id: string; value: string }>()
  const root = useRef<HTMLDivElement>(null)
  const current = useRef<
    { id: string; data: Promise<Thread | undefined> } | undefined
  >(undefined)
  const close = useRef(dismiss)
  close.current = dismiss
  async function get(row: typeof target) {
    if (row.thread !== thread.id && current.current?.id !== row.thread) {
      current.current = { id: row.thread, data: read(row.thread) }
    }
    const t = row.thread === thread.id ? thread : await current.current?.data
    const found = t?.turns.find((item) => item.id === row.id)
    const full = found && row.code ? fromTurn(found, row.code) : undefined
    const text = full ? itemText(full) : found?.[row.tag]
    if (!text) throw new Error()
    if (full?.kind === 'text') return full
    if (row.tag === 'documentText') return text
    const url = safePicture(text)
    if (!url?.startsWith('data:')) throw new Error()
    return url
  }
  async function selectItem(row: typeof target) {
    if (!row) return
    try {
      const value = await get(row)
      let chosen: Attachment
      if (typeof value !== 'string') chosen = value
      else if (row.tag === 'documentText') {
        chosen = { kind: 'text', content: value, name: row.label }
      } else chosen = await reference(value)
      if (root.current) {
        select({
          ...chosen,
          code: row.thread === thread.id ? row.code : undefined,
        })
      }
    } catch {
      if (root.current) fail('未能读取这份本机文件，请重新添加。')
    }
  }
  const getRef = useRef(get)
  getRef.current = get
  const act = useRef(selectItem)
  act.current = selectItem
  useEffect(() => {
    if (!target) return
    root.current
      ?.querySelector('[aria-selected=true]')
      ?.scrollIntoView({ block: 'nearest' })
    let active = true
    const timer = setTimeout(
      () => {
        void getRef
          .current(target)
          .then((value) => {
            if (active) {
              show({
                id: target.id + target.tag + (target.code || ''),
                value: typeof value === 'string' ? value : value.content,
              })
            }
          })
          .catch(() => {
            if (active) show(undefined)
          })
      },
      target.thread === thread.id ? 25 : 135
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [target, thread.id])
  useEffect(() => {
    const c = new AbortController()
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target instanceof Node && !root.current?.contains(e.target)) {
          close.current()
        }
      },
      { signal: c.signal }
    )
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.isComposing || e.key === 'å' || e.shiftKey) return
        if (e.key === 'Escape') close.current()
        else if (e.key === 'ArrowDown') {
          point((i) => Math.min(i + 1, list.length - 1))
        } else if (e.key === 'ArrowUp') point((i) => Math.max(0, i - 1))
        else if (e.key === 'Enter' && target) void act.current(target)
        else return
        e.preventDefault()
        e.stopImmediatePropagation()
      },
      { capture: true, signal: c.signal }
    )
    return () => c.abort()
  }, [list.length, target])
  const active =
    target && preview?.id === target.id + target.tag + (target.code || '')
      ? preview.value
      : ''
  return (
    <div ref={root} className="mentions">
      <div role="listbox" aria-label="历史文件">
        <small>
          <AtSign />
          引用本机文件
        </small>
        {list.map((row, i) => (
          <button
            type="button"
            role="option"
            key={row.thread + row.id + row.tag + (row.code || '')}
            aria-selected={real === i}
            onMouseEnter={() => point(i)}
            onFocus={() => point(i)}
            onClick={() => void selectItem(row)}
          >
            {row.tag === 'documentText' ? <FileText /> : <ImageIcon />}
            <span>
              <b>
                {row.code && <em>{row.code}　</em>}
                {row.label}
              </b>
              <small>{row.from}</small>
            </span>
          </button>
        ))}
        {!list.length && <p>暂无匹配的图片或文件</p>}
      </div>
      {target && (
        <aside>
          {active &&
            (target.tag === 'documentText' ? (
              <pre>{active.slice(0, 720)}</pre>
            ) : (
              <img src={active} alt="历史图片预览" />
            ))}
        </aside>
      )}
    </div>
  )
}
