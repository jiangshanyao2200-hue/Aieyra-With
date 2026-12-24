import type { Entry } from './session'

export type ThreadGroup = {
  id: string
  name: string
  collapsed?: boolean
}

const MAX_GROUPS = 40
const MAX_GROUP_NAME = 32
const MAX_TRACKED_THREADS = 1200

export function cleanGroupName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return [...raw.trim().replaceAll(/\s+/gu, ' ')].slice(0, MAX_GROUP_NAME).join('')
}

export function parseThreadGroups(raw: unknown): ThreadGroup[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: ThreadGroup[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const item = row as { id?: unknown; name?: unknown; collapsed?: unknown }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const name = cleanGroupName(item.name)
    if (!id || id.length > 64 || !name || seen.has(id)) continue
    seen.add(id)
    out.push({ id, name, ...(item.collapsed === true ? { collapsed: true } : {}) })
    if (out.length >= MAX_GROUPS) break
  }
  return out
}

export function parseThreadGroupMap(raw: unknown, groups: ThreadGroup[]): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const validIds = new Set(groups.map((g) => g.id))
  const out: Record<string, string> = {}
  let count = 0
  for (const [threadId, groupId] of Object.entries(raw as Record<string, unknown>)) {
    if (!threadId || threadId.length > 64 || typeof groupId !== 'string' || !validIds.has(groupId)) continue
    out[threadId] = groupId
    if (++count >= MAX_TRACKED_THREADS) break
  }
  return out
}

export function parseThreadOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item || item.length > 64 || seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= MAX_TRACKED_THREADS) break
  }
  return out
}

export function sortEntries(entries: Entry[], order?: string[]): Entry[] {
  if (!order?.length) return entries
  const rank = new Map<string, number>()
  order.forEach((id, idx) => rank.set(id, idx))
  return [...entries].sort((a, b) => {
    const ra = rank.get(a.id)
    const rb = rank.get(b.id)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra === undefined && rb !== undefined) return -1
    if (ra !== undefined && rb === undefined) return 1
    return b.updated - a.updated
  })
}

export function createGroup(groups: ThreadGroup[], rawName: string): { groups: ThreadGroup[]; created?: ThreadGroup } {
  const name = cleanGroupName(rawName)
  if (!name || groups.length >= MAX_GROUPS) return { groups }
  const created: ThreadGroup = { id: crypto.randomUUID(), name }
  return { groups: [...groups, created], created }
}

export function renameGroup(groups: ThreadGroup[], id: string, rawName: string): ThreadGroup[] {
  const name = cleanGroupName(rawName)
  if (!name) return groups
  return groups.map((g) => (g.id === id ? { ...g, name } : g))
}

export function toggleGroup(groups: ThreadGroup[], id: string): ThreadGroup[] {
  return groups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g))
}

export function removeGroup(
  groups: ThreadGroup[],
  threadGroups: Record<string, string>,
  id: string
): { groups: ThreadGroup[]; threadGroups: Record<string, string> } {
  const nextGroups = groups.filter((g) => g.id !== id)
  const nextMap: Record<string, string> = {}
  for (const [tid, gid] of Object.entries(threadGroups)) {
    if (gid !== id) nextMap[tid] = gid
  }
  return { groups: nextGroups, threadGroups: nextMap }
}

export function moveThreadToGroup(
  threadGroups: Record<string, string>,
  threadId: string,
  groupId?: string
): Record<string, string> {
  const next = { ...threadGroups }
  if (groupId) next[threadId] = groupId
  else delete next[threadId]
  return next
}

export function reorderThread(
  entries: Entry[],
  order: string[] | undefined,
  threadGroups: Record<string, string>,
  sourceId: string,
  targetId: string,
  position: 'before' | 'after'
): { threadOrder: string[]; threadGroups: Record<string, string> } {
  const sortedIds = sortEntries(entries, order).map((e) => e.id)
  if (sourceId === targetId || !sortedIds.includes(sourceId) || !sortedIds.includes(targetId)) {
    return { threadOrder: sortedIds, threadGroups }
  }
  const without = sortedIds.filter((id) => id !== sourceId)
  const idx = without.indexOf(targetId)
  const insertAt = position === 'after' ? idx + 1 : idx
  without.splice(insertAt, 0, sourceId)
  const targetGroup = threadGroups[targetId]
  const nextMap = moveThreadToGroup(threadGroups, sourceId, targetGroup)
  return { threadOrder: without, threadGroups: nextMap }
}

export function dropThreadOnGroup(
  entries: Entry[],
  order: string[] | undefined,
  threadGroups: Record<string, string>,
  groups: ThreadGroup[],
  sourceId: string,
  groupId?: string
): { threadOrder: string[]; threadGroups: Record<string, string>; groups: ThreadGroup[] } {
  const sortedIds = sortEntries(entries, order).map((e) => e.id)
  const nextMap = moveThreadToGroup(threadGroups, sourceId, groupId)
  const nextGroups = groupId
    ? groups.map((g) => (g.id === groupId && g.collapsed ? { ...g, collapsed: false } : g))
    : groups
  if (!sortedIds.includes(sourceId)) {
    return { threadOrder: sortedIds, threadGroups: nextMap, groups: nextGroups }
  }
  const without = sortedIds.filter((id) => id !== sourceId)
  const firstInBucket = without.findIndex((id) => (nextMap[id] || undefined) === groupId)
  if (firstInBucket >= 0) without.splice(firstInBucket, 0, sourceId)
  else without.unshift(sourceId)
  return { threadOrder: without, threadGroups: nextMap, groups: nextGroups }
}

export function pruneRemovedThread(
  threadGroups: Record<string, string> | undefined,
  threadOrder: string[] | undefined,
  threadId: string
): { threadGroups?: Record<string, string>; threadOrder?: string[] } {
  const patch: { threadGroups?: Record<string, string>; threadOrder?: string[] } = {}
  if (threadGroups && Object.hasOwn(threadGroups, threadId)) {
    const nextMap = { ...threadGroups }
    delete nextMap[threadId]
    patch.threadGroups = nextMap
  }
  if (threadOrder?.includes(threadId)) {
    patch.threadOrder = threadOrder.filter((id) => id !== threadId)
  }
  return patch
}
