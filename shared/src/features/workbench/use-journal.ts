import { local as installed } from './local'
import { recallIndex } from './snippet'
import { useCallback, useEffect, useRef, useState } from 'react'

import {
  threadReferences,
  defaults,
  preferences,
  newThread,
  openHistory,
  type Entry,
  type HistoryDB,
  type Settings,
  type Thread,
} from './session'

function loadPrefs(key: string, user: number): Settings {
  try {
    return preferences((installed ? installed.get(user, 'prefs') : localStorage.getItem(key)) ?? '{}', !!installed?.rail)
  } catch {
    /* Persistent storage is optional. */
  }
  return defaults
}

export function useJournal(user: number) {
  const prefix = `aieyra.studio.${user}`
  const [settings, setSettings] = useState(() => loadPrefs(`${prefix}.prefs`, user))
  const [thread, setThread] = useState<Thread>(newThread)
  const [history, list] = useState<Entry[]>([])
  const [ready, setReady] = useState(false)
  const [warning, warn] = useState('')
  const db = useRef<HistoryDB | undefined>(undefined)
  const changes = useRef<BroadcastChannel | null>(null)
  const session = useRef(new Map<string, Thread>())
  const sequence = useRef(0)
  const viewing = useRef(thread.id)
  const [syncing, setSyncing] = useState(false)
  const syncingCount = useRef(0)
  const busy = useCallback((on: boolean) => {
    syncingCount.current = Math.max(0, syncingCount.current + (on ? 1 : -1))
    if (mounted.current) setSyncing(syncingCount.current > 0)
  }, [])
  const [persistent, setPersistent] = useState(false)
  const index = useRef(new Map<string, Entry>())
  const task = useRef(0)
  const mounted = useRef(true)
  const refresh = useCallback(async () => {
    const version = ++task.current
    const entries = db.current
      ? await db.current.list()
      : [...session.current.values()]
    if (!mounted.current || version !== task.current) return
    if (db.current && session.current.size) {
      for (const t of session.current.values()) {
        const i = entries.findIndex((e) => e.id === t.id)
        if (i < 0) entries.push(t)
        else entries[i] = t
      }
    }
    index.current = new Map(entries.map((t) => [t.id, t]))
    list(entries.sort((a, b) => b.updated - a.updated))
  }, [])
  const read = useCallback(
    async (id: string) => session.current.get(id) ?? db.current?.get(id),
    []
  )
  useEffect(() => {
    let closed = false
    mounted.current = true
    const memory = session.current
    async function init() {
      try {
        try {
          const store = installed ? installed.history(user) : await openHistory(user)
          if (closed) {
            store.close()
            return
          }
          db.current = store
          setPersistent(true)
        } catch {
          warn('浏览器未开放本机存储。')
        }
        await refresh()
        if (closed) return
        if (typeof BroadcastChannel === 'function') {
          changes.current = new BroadcastChannel(`${prefix}.history`)
          changes.current.addEventListener(
            'message',
            () => void refresh().catch(() => warn('读取记录失败。'))
          )
        }
        const last = installed ? installed.get(user, 'last') : localStorage.getItem(`${prefix}.last`)
        if (last && index.current.has(last)) {
          const record = await read(last)
          if (record && !closed) {
            viewing.current = record.id
            setThread(record)
          }
        }
      } catch {
        warn('上次会话读取失败，请从侧栏重试。')
      } finally {
        if (!closed) setReady(true)
      }
    }
    void init()
    const refocus = () => {
      if (db.current) void refresh().catch(() => warn('读取记录失败。'))
    }
    if (installed) window.addEventListener('focus', refocus)
    return () => {
      window.removeEventListener('focus', refocus)
      closed = true
      mounted.current = false
      db.current?.close()
      db.current = undefined
      changes.current?.close()
      memory.clear()
    }
  }, [user, prefix, refresh, read])
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key !== `${prefix}.prefs`) return
      const next = preferences(e.newValue ?? '{}')
      setSettings((old) => ({
        ...old,
        favorites: next.favorites,
        parameters: next.parameters,
        groups: next.groups,
        threadGroups: next.threadGroups,
        threadOrder: next.threadOrder,
      }))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [prefix])
  function change(patch: Partial<Settings>) {
    const next = { ...settings, ...patch }
    setSettings(next)
    try {
      if (installed) {
        void installed.set(user, 'prefs', JSON.stringify(next))
          .catch(() => warn('当前偏好只在本页有效。'))
      } else localStorage.setItem(`${prefix}.prefs`, JSON.stringify(next))
    } catch {
      warn('当前偏好只在本页有效。')
    }
  }
  function activate(next: Thread) {
    viewing.current = next.id
    setThread(next)
    try {
      if (installed) {
        void installed.set(user, 'last', next.id)
          .catch(() => warn('未能记录上次打开的对话。'))
      } else localStorage.setItem(`${prefix}.last`, next.id)
    } catch {
      /* Session only. */
    }
  }
  async function select(id?: string, pending?: Thread) {
    const seq = ++sequence.current
    warn('')
    if (id && pending?.id === id) {
      activate(pending)
      return
    }
    if (!id) {
      activate(newThread())
      return
    }
    busy(true)
    try {
      const record = await read(id)
      if (!record) throw new Error()
      if (seq === sequence.current && mounted.current) activate(record)
    } catch {
      warn('会话已删除或暂时无法读取。')
    } finally {
      busy(false)
    }
  }
  async function remember(previous: Thread, next: Thread) {
    try {
      if (db.current) {
        await db.current.save(previous, next)
        session.current.delete(next.id)
      } else session.current.set(next.id, next)
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('另一标签页')) {
        const copy = {
          ...next,
          id: crypto.randomUUID(),
          title: `${next.title}（副本）`,
        }
        if (db.current) await db.current.save({ ...copy, updated: 0 }, copy)
        warn('原对话已在另一页更改，当前结果另存为副本。')
        return copy
      }
      throw err
    }
    return next
  }
  function publish(next?: Thread, removed?: string, origin?: string) {
    if (!mounted.current) return
    ++task.current
    if (removed) index.current.delete(removed)
    if (next) {
      const { id, updated, title } = next
      index.current.set(id, {
        id,
        updated,
        title,
        refs: threadReferences(next),
        ...recallIndex(next),
      })
      if (!origin || origin === viewing.current) activate(next)
    }
    list([...index.current.values()].sort((a, b) => b.updated - a.updated))
    changes.current?.postMessage('change')
  }
  async function commit(value: Thread, previous: Thread = thread) {
    const next = {
      ...value,
      updated: Math.max(previous.updated + 1, Date.now()),
    }
    busy(true)
    warn('')
    try {
      const saved = await remember(previous, next)
      publish(saved, undefined, previous.id)
      if (!db.current) warn('本机存储不可用，关闭页面前请复制回答或下载图片。')
      return saved
    } catch {
      const unsaved = { ...next, updated: previous.updated }
      session.current.set(next.id, unsaved)
      publish(unsaved, undefined, previous.id)
      warn('保存失败，请先复制回答或下载图片，再检查本机空间。')
      return unsaved
    } finally {
      busy(false)
    }
  }
  async function discard(cleanup: () => void) {
    busy(true)
    try {
      if (db.current) await db.current.save(thread)
      session.current.delete(thread.id)
      if (!mounted.current) return
      cleanup()
      publish(undefined, thread.id)
      await select()
    } catch {
      warn('删除失败，可能已有新版本。请刷新列表后再试。')
    } finally {
      busy(false)
    }
  }
  async function removeEntry(entry: Entry, cleanup?: () => void) {
    if (entry.id === viewing.current) {
      await discard(cleanup ?? (() => {}))
      return
    }
    busy(true)
    try {
      const target = index.current.get(entry.id) ?? entry
      if (db.current) await db.current.save(target)
      session.current.delete(entry.id)
      if (!mounted.current) return
      cleanup?.()
      publish(undefined, entry.id)
    } catch {
      warn('删除失败，可能已有新版本。请刷新列表后再试。')
    } finally {
      busy(false)
    }
  }
  return {
    settings,
    change,
    thread,
    history,
    read,
    ready,
    select,
    commit,
    discard,
    removeEntry,
    warning,
    persistent,
    refresh,
    syncing,
  }
}
