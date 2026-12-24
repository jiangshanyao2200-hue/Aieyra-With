import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

import { containsCredential } from './intents'
import type { Kind, Thread } from './session'

type Drafts = Record<string, string>

const storageKey = 'aieyra.studio.drafts'
const keyOf = (id: string, kind: Kind) => JSON.stringify([id, kind])
export function clearDrafts() {
  try {
    sessionStorage.removeItem(storageKey)
  } catch {
    /* Tab storage can be unavailable. */
  }
}
function read(user: number): Drafts {
  try {
    const data = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
    if (data?.user === user && Array.isArray(data.rows)) {
      return Object.fromEntries(
        data.rows.filter(
          ([key, text]: unknown[]) =>
            typeof key === 'string' &&
            typeof text === 'string' &&
            !containsCredential(text)
        )
      )
    }
  } catch {
    /* Keep the editor usable without tab storage. */
  }
  return {}
}

export function useDrafts(
  user: number,
  thread: Thread,
  kind: Kind,
  reserved?: string
) {
  const id = thread.turns.length || reserved === thread.id ? thread.id : 'new'
  const key = keyOf(id, kind)
  const [drafts, update] = useState(() => read(user))
  useLayoutEffect(() => {
    const save = () => {
      const rows = Object.entries(drafts)
        .filter(([, value]) => !containsCredential(value))
        .slice(-20)
      if (!rows.length) {
        clearDrafts()
        return
      }
      // On QuotaExceededError, evict oldest drafts iteratively before clearing everything.
      for (let start = 0; start < rows.length; start++) {
        try {
          sessionStorage.setItem(storageKey, JSON.stringify({ user, rows: rows.slice(start) }))
          return
        } catch {
          if (start === rows.length - 1) clearDrafts()
        }
      }
    }
    const timer = window.setTimeout(save, 250)
    window.addEventListener('pagehide', save)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pagehide', save)
    }
  }, [drafts, user])
  useEffect(() => {
    function onChange(e: StorageEvent) {
      if (e.key === null) update({})
    }
    window.addEventListener('storage', onChange)
    return () => window.removeEventListener('storage', onChange)
  }, [])
  const type = useCallback(
    (text: string, target: Kind = kind) => {
      const targetKey = keyOf(id, target)
      update((old) => {
        const next = { ...old }
        delete next[targetKey]
        if (text) next[targetKey] = text
        return next
      })
    },
    [id, kind]
  )
  function move(target?: string) {
    update((old) => {
      const next = { ...old }
      for (const k of ['chat', 'image'] as const) {
        const from = keyOf(id, k)
        const text = next[from]
        delete next[from]
        if (target && text) next[keyOf(target, k)] = text
      }
      return next
    })
  }
  function restoreEmpty(text: string, target: Kind, threadId: string) {
    const k = keyOf(threadId, target)
    update((old) => (old[k] ? old : { ...old, [k]: text }))
  }
  function migrate(from: string, to: string) {
    if (from === to) return
    update((old) => {
      const next = { ...old }
      for (const k of ['chat', 'image'] as const) {
        const source = keyOf(from, k),
          dest = keyOf(to, k)
        if (next[source] && !next[dest]) {
          next[dest] = next[source]
          delete next[source]
        }
      }
      return next
    })
  }
  return {
    draft: drafts[key] ?? '',
    restoreEmpty,
    migrate,
    id,
    type,
    move,
    hasDraft: (k: Kind) => !!drafts[keyOf(id, k)],
  }
}
