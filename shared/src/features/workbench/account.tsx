import { ShieldCheck, RefreshCw } from 'lucide-react'
import { useEffect, useState, useRef } from 'react'

import { quotaText } from '../home/portal-account-ui'
import { portalRequest } from '../home/portal-api'
import { Dialog } from './dialog'
import type { Period } from './intents'
import type { Model } from './session'

type Snapshot = Record<
  | 'quota_per_unit'
  | 'usd_exchange_rate'
  | 'requests'
  | 'tokens'
  | 'cost'
  | 'cacheKnownInput'
  | 'cached'
  | 'input'
  | 'output'
  | 'at'
  | 'selectedRequests'
  | 'selectedTokens'
  | 'selectedCost',
  number
>
const periods = {
  today: '今天',
  yesterday: '昨天',
  week: '本周',
  month: '本月',
  all: '累计',
}
const digits = new Intl.NumberFormat('zh-CN')
const fmt = (value: number) => digits.format(value)
export function AccountPanel({
  user,
  model,
  period,
  close,
  mode,
}: {
  user: number
  model?: Model
  period: Period
  close: () => void
  mode: 'usage' | 'private'
}) {
  const [range, choose] = useState<Period>(period)
  const [info, show] = useState<Snapshot>()
  const [error, fail] = useState(false)
  const [epoch, refresh] = useState(0)
  const cache = useRef(new Map<string, { data: Snapshot; expires: number }>())
  const name = model?.name ?? ''
  useEffect(() => {
    if (mode !== 'usage') return
    const id = JSON.stringify([user, name, range])
    const c = new AbortController()
    const { signal } = c
    fail(false)
    const hit = cache.current.get(id)
    if (hit && hit.expires > Date.now()) {
      show(hit.data)
      return
    }
    show(undefined)
    const timer = setTimeout(() => {
      void portalRequest<Snapshot>('/api/user/workbench-account', signal, {
        user,
        body: { period: range, model: name },
      })
        .then((data) => {
          if (signal.aborted) return
          if (
            !data?.at ||
            Object.values(data).some((v) => !Number.isFinite(v)) ||
            !Number.isFinite(data.cacheKnownInput) ||
            data.cached > data.cacheKnownInput ||
            data.input < data.cacheKnownInput
          ) {
            throw new Error()
          }
          cache.current.set(id, { data, expires: Date.now() + 12000 })
          show(data)
        })
        .catch(() => {
          if (!signal.aborted) fail(true)
        })
    }, 180)
    return () => {
      clearTimeout(timer)
      c.abort()
    }
  }, [user, range, name, epoch, mode])
  function reload() {
    cache.current.clear()
    show(undefined)
    fail(false)
    refresh((i) => i + 1)
  }
  if (mode === 'private') {
    return (
      <Dialog title='保护账户信息' close={close}>
        <div className='privacy-mark'>
          <ShieldCheck />
        </div>
        <h3>已在本机拦下本次发送</h3>
        <p>请移除密钥、密码等敏感信息后再发送。</p>
      </Dialog>
    )
  }
  const money = (v: number) => (info ? quotaText(v, info, 2) : '—')
  const rate = info?.cacheKnownInput ? info.cached / info.cacheKnownInput : null
  return (
    <Dialog title='工作台用量' close={close}>
      <div className='account-card'>
        <div className='account-tabs' role='group' aria-label='统计周期'>
          {(Object.keys(periods) as Period[]).map((k) => (
            <button
              type='button'
              aria-pressed={k === range}
              key={k}
              onClick={() => {
                if (k !== range) {
                  show(undefined)
                  fail(false)
                  choose(k)
                }
              }}
            >
              {periods[k]}
            </button>
          ))}
        </div>
        {info && (
          <div className='usage-detail'>
            <div className='account-balance'>
              <span>{periods[range]}消费</span>
              <strong>{money(info.cost)}</strong>
              <button
                className='icon'
                aria-label='刷新用量'
                type='button'
                onClick={reload}
              >
                <RefreshCw />
              </button>
            </div>
            <dl>
              {[
                ['请求数', info.requests],
                ['总 Token', info.tokens],
                ['输入', info.input],
                ['输出', info.output],
              ].map(([label, count]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd title={fmt(Number(count))}>{fmt(Number(count))}</dd>
                </div>
              ))}
            </dl>
            <section className='cache-report'>
              <div>
                <span>缓存读取</span>
                <b>
                  {rate === null && (info.input ? '未上报' : '—')}
                  {rate !== null && `${fmt(info.cached)} Token`}
                </b>
              </div>
              <div className='cache-track' aria-hidden>
                <i style={{ width: `${String((rate ?? 0) * 100)}%` }} />
              </div>
              <div>
                <span>
                  {rate !== null && info.cacheKnownInput < info.input
                    ? '已上报输入命中率'
                    : '缓存命中率'}
                </span>
                <b>
                  {rate === null
                    ? '—'
                    : rate.toLocaleString('zh-CN', {
                        style: 'percent',
                        maximumFractionDigits: 2,
                      })}
                </b>
              </div>
            </section>
            {model && (
              <div className='model-stat'>
                <b>{name}</b>
                <span>
                  {fmt(info.selectedRequests)} 次　{fmt(info.selectedTokens)}{' '}
                  Token　{money(info.selectedCost)}
                </span>
              </div>
            )}
            <small>
              仅平台工作台　北京时间{' '}
              {new Date(info.at * 1000).toLocaleString('zh-CN', {
                timeZone: 'Asia/Shanghai',
                hour12: false,
              })}
            </small>
          </div>
        )}
        {!info && error && (
          <p role='alert'>
            汇总暂不可用，请稍后再试。
            <button type='button' className='plain' onClick={reload}>
              刷新
            </button>
          </p>
        )}
        {!info && !error && <p role='status'>正在读取工作台用量…</p>}
      </div>
    </Dialog>
  )
}
