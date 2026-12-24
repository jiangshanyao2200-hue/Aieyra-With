import { displayRatio } from '../../lib/display-ratio'
import type { SystemStatus } from '../auth/types'
import { panelButton } from './portal-api'
import type { Account } from './portal-identity'

export type Policy = NonNullable<SystemStatus['data']>
export type Group = {
  ratio?: number | string
  available?: boolean
  desc?: string
}
export type Groups = Record<string, Group>
export type Page<T> = { items: T[]; total: number }
export interface AccountView {
  self: Account
  signal: AbortSignal
  read: <T>(path: string, refresh?: boolean) => Promise<T>
  secret: (id: number) => Promise<{ key: string }>
  policy: () => Promise<Policy>
  save: (
    path: string,
    body: unknown,
    method: string,
    success: string,
    page?: number
  ) => Promise<boolean>
  notice: (message: string) => void
  turn: (page: number) => void
  page: number
}
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  value = '',
  cls = ''
) {
  const node = document.createElement(tag)
  node.textContent = value
  if (cls) node.className = cls
  return node
}
// This page uses only a small fixed set of precision pairs.
const decimals = new Map<number, Intl.NumberFormat>()
export function decimal(n: number, min: number, max: number) {
  const key = 100 * min + max
  let formatter = decimals.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat('zh-CN', {
      minimumFractionDigits: min,
      maximumFractionDigits: max,
    })
    decimals.set(key, formatter)
  }
  return formatter.format(n)
}
export function quotaText(quota: number, policy: Policy, digits = 4) {
  const unit = Number(policy.quota_per_unit)
  const exchange = Number(policy.usd_exchange_rate)
  if (!(unit > 0 && exchange > 0)) return `${decimal(quota, 0, 0)} 额度`
  const amount = (quota / unit) * exchange
  const symbol = '¥'
  const smallest = 10 ** -digits
  if (amount > 0 && amount < smallest) {
    return `<${symbol}${smallest.toFixed(digits)}`
  }
  return symbol + decimal(amount, digits === 2 ? 2 : 3, digits)
}
export function scaled(n: number, unit: 'K' | 'M') {
  const divisor = unit === 'M' ? 1e6 : 1e3
  return `${decimal(n / divisor, 0, unit === 'M' ? 6 : 3)} ${unit}`
}
export function formatRequestCount(value: number): string {
  const n = Math.max(0, Math.round(Number.isFinite(value) ? value : 0))
  if (n < 1000) return `${n}次`
  if (n < 10_000) {
    const q = Math.round((n / 1000) * 10) / 10
    if (q >= 10) return '1万次'
    return `${Number.isInteger(q) ? String(q) : q.toFixed(1)}千次`
  }
  const w = Math.round((n / 10_000) * 10) / 10
  if (w >= 100) return `${Math.round(n / 10_000)}万次`
  return `${Number.isInteger(w) ? String(w) : w.toFixed(1)}万次`
}
export function groupText(name: string, groups: Groups, fallback: string) {
  const group = name || fallback
  const ratio = groups[group]?.ratio
  const fallbackRate = group === 'auto' ? '按路由倍率' : '倍率未提供'
  const rate =
    typeof ratio === 'number' && Number.isFinite(ratio)
      ? `${displayRatio(ratio)}×`
      : fallbackRate
  return `${group || '账户默认'} · ${rate}`
}
export function metric(label: string, value: string) {
  const item = el('div', '', 'account-metric')
  item.append(el('dt', label), el('dd', value))
  if (value) item.dataset.hint = `${label} · ${value}`
  return item
}
export function paginate(
  total: number,
  page: number,
  size: number,
  turn: (page: number) => void
) {
  const nav = el('nav', '', 'account-pages')
  nav.setAttribute('aria-label', '翻页')
  if (total <= size && page === 1) return nav
  const prev = panelButton('上一页', () => turn(page - 1))
  const next = panelButton('下一页', () => turn(page + 1))
  prev.disabled = page <= 1
  next.disabled = page * size >= total
  nav.append(
    prev,
    el('span', `${page} / ${Math.max(1, Math.ceil(total / size))}`),
    next
  )
  return nav
}
export async function copyText(
  value: string,
  parent: HTMLElement,
  signal: AbortSignal,
  notice: (message: string) => void,
  label: string
) {
  if (signal.aborted || document.hidden || !parent.isConnected) return
  try {
    await navigator.clipboard.writeText(value)
    if (!signal.aborted) notice(`${label}已复制。`)
  } catch {
    if (signal.aborted || document.hidden || !parent.isConnected) return
    parent.querySelector<HTMLInputElement>('.manual-copy')?.blur()
    const input = el('input', '', 'manual-copy')
    const cleanup = new AbortController()
    const options = { signal: cleanup.signal }
    const timer = window.setTimeout(clear, 30000)
    function clear() {
      clearTimeout(timer)
      cleanup.abort()
      input.value = ''
      input.remove()
    }
    input.readOnly = true
    input.autocomplete = 'off'
    input.spellcheck = false
    input.value = value
    input.setAttribute('aria-label', `手动复制${label}`)
    input.addEventListener('blur', clear, options)
    input.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') clear()
      },
      options
    )
    document.addEventListener('visibilitychange', clear, options)
    window.addEventListener('pagehide', clear, options)
    signal.addEventListener('abort', clear, options)
    parent.append(input)
    input.focus()
    input.select()
    notice(`请手动复制${label}，离开或 30 秒后自动关闭。`)
  }
}
